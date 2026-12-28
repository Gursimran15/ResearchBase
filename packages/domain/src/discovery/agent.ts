// A lookup with the help of an AI agent that the reader chose (REQ-GRF-15). What an agent names is a hint, not a source: each
// paper is looked up, and only what a scholarly service has under that title is a paper here.
import { itemsOf } from '../ai/answer';
import type { Method } from '../ai/method';
import { parseIdentifier, text, type Identifier } from '../biblio/identifiers';
import { normTitle } from '../biblio/zoteroPlan';
import { wordForm } from '../library/related';
import type { Found } from './found';

export interface Named { title: string; authors: string; year: number | null; identifier: Identifier | null; why: string }
export const MOST_NAMED = 15;
/** As long as a question can be. */
export const QUESTION = 2_000;

export function buildAgentQuestion(question: string, papers: readonly { title: string; year: number | null; doi?: string; arxiv?: string }[], method: Pick<Method, 'lookup'>, mark: string): { role: 'system' | 'user'; content: string }[] {
  const clean = (s: string) => s.split(mark).join('').replace(/\s+/g, ' ').trim();
  const known = papers.map((p, i) => `[Paper ${i + 1}: ${clean(p.title).slice(0, 300)}${p.year ? ` (${p.year})` : ''}${p.doi ? `, doi:${clean(p.doi)}` : p.arxiv ? `, arXiv:${clean(p.arxiv)}` : ''}]`);
  return [
    { role: 'system', content: [...method.lookup, `The marker line is: ${mark}`].join('\n') },
    { role: 'user', content: [...(known.length ? [mark, '[Papers the researcher has already]', ...known, mark] : []), `The question: ${clean(question).slice(0, QUESTION)}`].join('\n') },
  ];
}

/** The papers an agent named, each once; null where its answer has not the form that was asked for. */
export function readNamed(raw: string): Named[] | null {
  const items = itemsOf(raw);
  if (!items) return null;
  const said = (v: unknown, n: number) => (typeof v === 'string' ? text(v, n) : Array.isArray(v) ? text(v.filter((x) => typeof x === 'string').join(', '), n) : '');
  const out: Named[] = [];
  for (const i of items) {
    const title = said(i.title, 500);
    if (!title || out.some((n) => normTitle(n.title) === normTitle(title))) continue;
    const y = Number(i.year);
    out.push({ title, authors: said(i.authors, 300), year: Number.isInteger(y) && y >= 1000 && y <= 2200 ? y : null, identifier: parseIdentifier(said(i.doi, 300)) ?? parseIdentifier(said(i.arxiv, 300)), why: said(i.why, 600) });
    if (out.length === MOST_NAMED) break;
  }
  return out;
}

/** The same title: equal, or one is the other without its subtitle. */
export function sameTitle(a: string, b: string): boolean {
  const [x, y] = [normTitle(a), normTitle(b)];
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, b] : [y, a];
  return short.split(' ').length >= 3 && normTitle(long.split(/[:–—]/)[0]!) === short;
}

/** Nearly the same title: for keeping something here, where a word more, less or changed must not let it go; singular and plural are one. */
export function likeTitle(a: string, b: string): boolean {
  if (sameTitle(a, b)) return true;
  const [x, y] = [a, b].map((t) => new Set(normTitle(t).split(' ').filter(Boolean).map(wordForm))) as [Set<string>, Set<string>];
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both) >= 0.75 || (x.size === y.size && x.size >= 3 && both === x.size - 1);
}

/** Whether a paper of a service is the one that was named: by its title, and where only that was searched for, by an author or the year too. */
export function isNamed(n: Named, f: Found, by: 'identifier' | 'title'): boolean {
  if (!sameTitle(n.title, f.record.title)) return false;
  if (by === 'identifier') return true;
  const people = ` ${normTitle(n.authors)} `;
  return (n.year !== null && f.record.year !== null && Math.abs(n.year - f.record.year) <= 1) || f.record.authors.some((a) => normTitle(a.family) && people.includes(` ${normTitle(a.family)} `));
}
