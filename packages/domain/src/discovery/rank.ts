// The order of what was found around some papers (READ-TRI-01, READ-TRI-03, READ-PRIN-06): plain rules on this computer, each
// with its reason. The order hides nothing: some of what stands below the cut is drawn at random, and what is far away is listed.
import { normTitle } from '../biblio/zoteroPlan';
import type { Id } from '../types';
import { keysOf, type Found } from './found';

/** A paper of the library that a search starts from, as a service knows it. */
export interface Seed {
  workId: Id;
  title: string;
  found: Found;
  /** What its list of references gave, where only Crossref has one. */
  names?: Set<Id>;
}
export interface Ranked {
  id: Id;
  /** From 0 to 1. */
  score: number;
  reasons: string[];
  /** The papers it was found by, and how. */
  to: { workId: Id; how: 'cited' | 'cites' | 'shares' | 'author' }[];
}

const some = (names: readonly string[]) => (names.length === 1 ? `“${names[0]}”` : names.length === 2 ? `“${names[0]}” and “${names[1]}”` : `“${names[0]}” and ${names.length - 1} more`);

/** So many references in common say something; a paper with few references needs fewer. */
const alike = (shared: number, of: number) => shared > 0 && shared >= Math.min(3, of);

/** `opened`: papers of the search itself that were opened up. They give reasons, and no place in the order. */
export function rank(found: readonly Found[], seeds: readonly Seed[], year: number, opened: readonly Seed[] = []): Ranked[] {
  const at = [...seeds, ...opened].map(({ workId, title, names, found: f }, i) => ({ workId, title, names, first: i < seeds.length, id: f.openalex?.id, cites: new Set(f.openalex?.cites), people: new Set(f.openalex?.authors.map((a) => a.id)) }));
  const own = new Set(seeds.flatMap((s) => [s.found.id, ...keysOf(s.found.record)]));
  return found.filter((f) => ![f.id, ...keysOf(f.record)].some((k) => own.has(k))).map((f): Ranked => {
    const { id, cites: refs, authors } = f.openalex ?? { id: '', cites: [], authors: [], venue: null };
    const cited = at.filter((s) => s.workId !== f.id && (s.cites.has(id) || s.names?.has(f.id)));
    const cites = at.filter((s) => s.id !== undefined && refs.includes(s.id));
    const shares = at.filter((s) => s.first).map((s) => ({ s, n: new Set(refs.filter((c) => s.cites.has(c))).size })).filter((x) => alike(x.n, x.s.cites.size)).sort((a, b) => b.n - a.n);
    const people = at.filter((s) => s.first).flatMap((s) => { const a = authors.find((x) => s.people.has(x.id)); return a ? [{ name: a.name, s }] : []; });
    const linked = new Set([...cited, ...cites].filter((s) => s.first).map((s) => s.workId)).size;
    const score = 0.45 * (seeds.length ? linked / seeds.length : 0) + 0.25 * Math.min(1, (shares[0]?.n ?? 0) / 10) + (people.length ? 0.1 : 0)
      + 0.15 * Math.min(1, Math.log10(1 + (f.citations ?? 0)) / 4) + (f.record.year !== null && year - f.record.year <= 2 ? 0.05 : 0);
    return {
      id: f.id, score: Math.round(score * 100) / 100,
      reasons: [
        ...(cited.length ? [`cited by ${some(cited.map((s) => s.title))}`] : []), ...(cites.length ? [`cites ${some(cites.map((s) => s.title))}`] : []),
        ...(shares[0] ? [`has ${shares[0].n} ${shares[0].n === 1 ? 'reference' : 'references'} in common with “${shares[0].s.title}”`] : []),
        ...(people[0] ? [`by ${people[0].name}, who also wrote “${people[0].s.title}”`] : []),
      ],
      to: [...cited.map((s) => ({ workId: s.workId, how: 'cited' as const })), ...cites.map((s) => ({ workId: s.workId, how: 'cites' as const })), ...shares.map((x) => ({ workId: x.s.workId, how: 'shares' as const })), ...people.map((p) => ({ workId: p.s.workId, how: 'author' as const }))],
    };
  }).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}

/** Whether a paper is about something else than those a search began with. Without a topic on both sides nothing is known about that. */
export function apart(f: Found, seeds: readonly Seed[]): boolean {
  const near = new Set(seeds.flatMap((s) => s.found.topics).map(normTitle));
  return near.size > 0 && f.topics.length > 0 && !f.topics.some((x) => near.has(normTitle(x)));
}

/** A paper as a list shows it. `draw` is drawn once for it, so that the same ones are named while a search goes on. */
export interface Listed { id: Id; citations: number | null; apart: boolean; draw: number }
/** What an order hides below its cut: the best-cited papers about something else, and a few at random. Taken from the list as it is shown (review M41-01). */
export function belowCut(shown: readonly Listed[], o: { cut: number; far: number; below: number }): { far: Id[]; below: Id[] } {
  const low = shown.slice(o.cut);
  const far = low.filter((x) => x.apart).sort((a, b) => (b.citations ?? 0) - (a.citations ?? 0)).slice(0, o.far).map((x) => x.id);
  return { far, below: low.filter((x) => !far.includes(x.id)).sort((a, b) => a.draw - b.draw).slice(0, o.below).map((x) => x.id) };
}

/** So many of them, each with the same chance. */
export function drawn(from: readonly Id[], n: number, random: () => number): Id[] {
  const rest = [...from];
  const out: Id[] = [];
  while (out.length < n && rest.length) out.push(...rest.splice(Math.floor(random() * rest.length), 1));
  return out;
}

/** Words that say nothing about what a paper is about. */
const LITTLE = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'is', 'of', 'on', 'or', 'the', 'to', 'with', 'via', 'using', 'based', 'towards', 'toward']);
const wordsOf = (s: string): string[] => normTitle(s).split(' ').filter((w) => w.length > 1 && !LITTLE.has(w));
/** The same word with or without its usual endings: “graphs” is “graph”, “visualization” is “visualisation”. */
// “es” goes only after a hissing sound (“classes”, “boxes”, “searches”), so that “databases” meets “database” (review R4-2-11).
const stem = (w: string): string => w.replace(/isation/g, 'ization').replace(/ies$/, 'y').replace(/(ss|x|z|ch|sh)es$/, '$1').replace(/([^s])s$/, '$1').slice(0, 8);

/**
 * How near a paper is to the words of a search, from 0 to 1, on this computer (Run 4 W3): the words in its title weigh twice those
 * in its abstract, all of them in the title together as typed more, and a title that is just the words most. Every service orders its own answers by its own measure;
 * this puts them into one list.
 */
export function nearWords(f: Found, words: string): number {
  const asked = [...new Set(wordsOf(words).map(stem))];
  if (!asked.length) return 0;
  const title = new Set(wordsOf(f.record.title).map(stem));
  const abstract = new Set(wordsOf(f.record.abstract ?? '').map(stem));
  const inTitle = asked.filter((w) => title.has(w)).length / asked.length;
  const inAbstract = asked.filter((w) => abstract.has(w) || title.has(w)).length / asked.length;
  const [t, w] = [normTitle(f.record.title), normTitle(words)];
  const together = asked.length > 1 && t.includes(w) ? 1 : 0;
  // A title typed as it is: the paper the person looks for.
  const exact = t === w ? 1 : 0;
  return Math.round(((2 * inTitle + inAbstract + together + exact) / 5) * 1000) / 1000;
}

/** The papers of a search by words, the nearest to the words first (in steps of a tenth), then the most cited, then as they came. */
export function byWords(found: readonly Found[], words: string): Found[] {
  // In steps of a tenth: a little nearer does not put a paper before one cited a hundred times as often.
  const near = new Map(found.map((f) => [f.id, Math.round(nearWords(f, words) * 10)]));
  return found.map((f, i) => ({ f, i })).sort((a, b) => near.get(b.f.id)! - near.get(a.f.id)! || (b.f.citations ?? 0) - (a.f.citations ?? 0) || a.i - b.i).map((x) => x.f);
}
