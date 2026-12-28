// Getting to know an area from a few papers of it (READ-TRI-04): what they cite together, then the people and the places that recur
// among these and the papers themselves. The same for a service's answers and for the library's own citations.
import type { Id } from '../types';

export interface SurveyPaper {
  id: Id;
  cites: readonly Id[];
  authors: readonly { id: string; name: string }[];
  venue: { id: string; name: string } | null;
}
export interface Recurring { id: string; name: string; papers: Id[] }
export interface Survey {
  /** Cited by two or more of the papers begun with, the most shared first. */
  shared: { id: Id; by: Id[] }[];
  authors: Recurring[];
  venues: Recurring[];
}

const MOST = 10;

/**
 * `known` gives what is known of a shared reference; one that is not known yet still counts as shared. `also`: other papers among
 * which people and places are counted, for one paper alone those it cites and those that cite it.
 */
export function survey(seeds: readonly SurveyPaper[], known: (id: Id) => SurveyPaper | undefined, also: readonly SurveyPaper[] = []): Survey {
  const by = new Map<Id, Id[]>();
  for (const s of seeds) for (const c of new Set(s.cites)) if (c !== s.id) { const l = by.get(c); if (l) l.push(s.id); else by.set(c, [s.id]); }
  const shared = [...by].filter(([, from]) => from.length >= 2).map(([id, from]) => ({ id, by: from })).sort((a, b) => b.by.length - a.by.length || (a.id < b.id ? -1 : 1));
  const among = new Map<Id, SurveyPaper>([...also, ...seeds].map((s) => [s.id, s]));
  for (const { id } of shared) { const p = known(id); if (p && !among.has(id)) among.set(id, p); }
  const recurring = (of: (p: SurveyPaper) => readonly { id: string; name: string }[]): Recurring[] => {
    const n = new Map<string, Recurring>();
    for (const p of among.values()) for (const x of new Map(of(p).map((y) => [y.id, y])).values()) { const r = n.get(x.id); if (r) r.papers.push(p.id); else n.set(x.id, { ...x, papers: [p.id] }); }
    return [...n.values()].filter((r) => r.papers.length >= 2).sort((a, b) => b.papers.length - a.papers.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1)).slice(0, MOST);
  };
  return { shared, authors: recurring((p) => p.authors), venues: recurring((p) => (p.venue ? [p.venue] : [])) };
}
