// What is known between papers (REQ-GRF-01, REQ-GRF-07): citations with their evidence, links a person made, proposals
// nobody decided yet, and what is computed. Each is its own kind, so none can be taken for another.
import type { AiFragment, CitationEdge, Id, NuggetLink } from '../types';

export interface PaperLinks {
  edges: CitationEdge[];
  /** Which of the papers asked about have a reference list that was recognised; what another one cites is unknown, not nothing. */
  listed: Id[];
  /** Reference lists are still being looked through: there may be more. */
  looking?: boolean;
}

/** The same between the papers of a group, worked out when it is asked for and kept nowhere (ADR 0036). */
export interface GroupLinks extends PaperLinks {
  /** Which of them this person has too: in the library, or read here; their own reading status is there. */
  mine: { paperId: Id; workId: Id }[];
}

/** So many references of two papers must be the same before they are called similar. */
export const SHARED = 3;
/** More links of this kind than these would hide every other one. */
export const MOST_SIMILAR = 2_000;

type Pair = { from: Id; to: Id };

/** No: not asked for. Among: between the papers asked about. Around: between them and any other paper. */
export const SIMILAR = ['no', 'among', 'around'] as const;
export type Similar = (typeof SIMILAR)[number];

/** What more papers than these cite does not bring two of them together on its own: it would be as many pairs as papers squared. */
const WIDELY = 300;

/**
 * Papers that cite the same papers of the library, with how many; the most alike first. With `of`, only pairs with one
 * of these. It stops after each cited paper, so that a large library is gone through between other work.
 */
export function* sharedReferences(cites: readonly Pair[], of?: ReadonlySet<Id>): Generator<undefined, CitationEdge[]> {
  const citing = new Map<Id, Set<Id>>();
  for (const { from, to } of cites) {
    const l = citing.get(to);
    if (l) l.add(from);
    else citing.set(to, new Set([from]));
  }
  const wide = [...citing.values()].filter((l) => l.size > WIDELY);
  const count = new Map<Id, Map<Id, number>>();
  for (const l of citing.values()) {
    if (l.size > WIDELY) continue;
    yield;
    const by = [...l].sort();
    by.forEach((a, i) => {
      for (const b of by.slice(i + 1)) {
        if (of && !of.has(a) && !of.has(b)) continue;
        let row = count.get(a);
        if (!row) count.set(a, (row = new Map()));
        row.set(b, (row.get(b) ?? 0) + 1);
      }
    });
  }
  const pairs: (Pair & { n: number })[] = [];
  for (const [from, row] of count) {
    yield;
    const shared = wide.filter((l) => l.has(from));
    for (const [to, some] of row) {
      const n = some + shared.filter((l) => l.has(to)).length;
      if (n >= SHARED) pairs.push({ from, to, n });
    }
  }
  return pairs
    .sort((a, b) => b.n - a.n || (a.from + a.to < b.from + b.to ? -1 : 1)).slice(0, MOST_SIMILAR)
    .map(({ from, to, n }) => ({ id: `similar:${from}:${to}`, from, to, kind: 'similar', source: 'their reference lists', evidence: 'computed', score: n, label: `${n} references in common` }));
}

/** Equal statements about the same two papers, once, with how often. */
function once(all: readonly (Pair & { relation: string })[], of: Pick<CitationEdge, 'kind' | 'source' | 'evidence'>): CitationEdge[] {
  const n = new Map<string, { e: Pair & { relation: string }; n: number }>();
  for (const e of all) {
    const id = `${of.kind}:${e.from}:${e.to}:${e.relation}`;
    const was = n.get(id);
    if (was) was.n++;
    else n.set(id, { e, n: 1 });
  }
  return [...n].map(([id, x]) => ({ id, from: x.e.from, to: x.e.to, ...of, label: x.n > 1 ? `${x.e.relation} (${x.n})` : x.e.relation }));
}

/** Links between papers that the reader made, or took over from a proposal after checking it. */
export const madeLinks = (links: readonly NuggetLink[]): CitationEdge[] =>
  once(links.flatMap((l) => (l.target.kind === 'work' ? [{ from: l.workId, to: l.target.id, relation: l.relation }] : [])), { kind: 'researcher', source: 'you', evidence: 'human' });

/** Links a model proposed and nobody took or refused yet. */
export const proposedLinks = (fragments: readonly AiFragment[]): CitationEdge[] =>
  once(fragments.flatMap((f) => (f.kind === 'link' && !f.decision && f.meta?.targetKind === 'work' ? [{ from: f.workId, to: String(f.meta.targetId), relation: String(f.meta.relation) }] : [])),
    { kind: 'ai-suggested', source: 'a model', evidence: 'pending' });
