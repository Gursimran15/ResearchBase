/**
 * Search of what is served (plan M1.7): words normalised, stemmed by a small English stemmer of our own, a word of four
 * letters or more also matching as the start of a longer one, every match scored before the limit, ranked by the field
 * it is in and by how many words of the question it has.
 */

/** Lower case, accents taken off, split on anything that is not a letter or a digit. */
export const words = (s: string): string[] => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

const VOWEL = /[aeiouy]/;
/**
 * A light English stemmer: plural and common derivational endings, so that "networks", "networking" and "networked"
 * meet "network", and "studies" meets "study". Words of three letters or fewer, and numbers, are kept as they are.
 */
export function stem(w: string): string {
  if (w.length <= 3 || /^\p{N}+$/u.test(w)) return w;
  let s = w;
  const cut = (end: string, to = '') => (s.endsWith(end) && VOWEL.test(s.slice(0, -end.length)) && s.length - end.length + to.length >= 3 ? ((s = s.slice(0, -end.length) + to), true) : false);
  // Plurals and the possessive.
  if (s.endsWith("'s")) s = s.slice(0, -2);
  if (!cut('sses', 'ss') && !cut('ies', 'y') && !s.endsWith('ss') && !s.endsWith('us') && !s.endsWith('is')) cut('s');
  // Verb endings; a doubled consonant left behind is made single ("running" → "run").
  if (cut('ing') || cut('ed')) {
    if (/([^aeiouslz])\1$/.test(s)) s = s.slice(0, -1);
  }
  // Common derivations.
  for (const [end, to] of [['ational', 'ate'], ['ization', 'ize'], ['ation', 'ate'], ['iveness', 'ive'], ['fulness', 'ful'], ['ousness', 'ous'], ['ality', 'al'], ['ivity', 'ive'], ['ness', ''], ['ment', ''], ['ly', '']] as const) if (cut(end, to)) break;
  // A final "e" is dropped, so that "compute" and "computing" meet.
  if (s.length > 4 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

export interface Field { text: string; weight: number }
/** Title, authors, abstract and venue, in that order of weight (plan M1.7). */
export const WEIGHTS = { title: 8, authors: 4, abstract: 2, venue: 1 } as const;

/**
 * The score of a paper for a question: for each word of the question, the weight of the best field that has it
 * (whole, as its stem, or, for words of four letters or more, as the start of a longer word); zero when any word of
 * the question is missing, so that every word must be found.
 */
export function score(question: readonly string[], fields: readonly Field[]): number {
  const s = matched(question, fields);
  return s.found === question.length ? s.total : 0;
}

/** How many words of the question a paper has, and their weight together. */
function matched(question: readonly string[], fields: readonly Field[]): { found: number; total: number } {
  if (!question.length) return { found: 0, total: 0 };
  const indexed = fields.map((f) => { const ws = words(f.text); return { weight: f.weight, exact: new Set(ws), stems: new Set(ws.map(stem)), all: ws }; });
  let total = 0;
  let found = 0;
  for (const q of question) {
    const qs = stem(q);
    let best = 0;
    for (const f of indexed) {
      const hit = f.exact.has(q) ? 1 : f.stems.has(qs) ? 0.9 : q.length >= 4 && f.all.some((w) => w.startsWith(q) || stem(w).startsWith(qs)) ? 0.6 : 0;
      best = Math.max(best, hit * f.weight);
    }
    if (best > 0) { found += 1; total += best; }
  }
  return { found, total };
}

/**
 * Words that say nothing of what a paper is about, left out of a question (review R5-3-12): "papers about moss" is a
 * question about moss. Where a question has only such words, they are kept.
 */
export const COMMON = new Set(('a an and are as at be by for from has have how i in is it its me my of on or that the their this to was were what which who with ' +
  'about any all do does find give list my show some tell paper papers article articles study studies work works research publication publications library').split(' '));
export function questionWords(question: string): string[] {
  const all = [...new Set(words(question))];
  const kept = all.filter((w) => !COMMON.has(w));
  return kept.length ? kept : all;
}

/**
 * Every candidate scored, then sorted best first (ties by title), then limited. The papers with every word of the
 * question come first; where none has them all, those with most of them, and `partial` says so.
 */
export function ranked<T>(items: readonly T[], question: string, fields: (t: T) => Field[] | null, title: (t: T) => string, limit: number): { items: T[]; partial: boolean } {
  const q = questionWords(question);
  if (!q.length) return { items: [], partial: false };
  const scored: { t: T; found: number; s: number }[] = [];
  for (const t of items) {
    const f = fields(t);
    if (!f) continue;
    const m = matched(q, f);
    if (m.found > 0) scored.push({ t, found: m.found, s: m.total });
  }
  const whole = scored.filter((x) => x.found === q.length);
  const partial = !whole.length && q.length > 1;
  const pool = whole.length ? whole : partial ? scored : [];
  return { items: pool.sort((a, b) => b.found - a.found || b.s - a.s || title(a.t).localeCompare(title(b.t))).slice(0, limit).map((x) => x.t), partial: partial && pool.length > 0 };
}
export const rank = <T>(...a: Parameters<typeof ranked<T>>): T[] => ranked(...a).items;
