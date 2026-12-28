// What the reader connected to their papers (REQ-GRF-09): topics that papers share, nuggets, open problems, ideas and wiki
// pages. All of it is there already: nothing is worked out by a model, and nothing is asked elsewhere.
import type { CitationEdge, Id, Idea, Nugget, NuggetLink, OpenProblem, WikiPage } from '../types';
import { findPageByTitle, linksOf, paperOf } from '../wiki/links';

export const THINGS = ['topic', 'nugget', 'problem', 'idea', 'page'] as const;
export type ThingKind = (typeof THINGS)[number];

export interface Thing {
  id: Id;
  kind: ThingKind;
  title: string;
  /** What it leads to; a topic leads nowhere. */
  opens: { kind: 'paper' | 'idea' | 'problems' | 'wiki'; id: Id } | null;
}

/** Between two of them, or one and a paper. One that names a relation is a link of the reader's like any other. */
export type Tie = Omit<CitationEdge, 'kind' | 'evidence'> & { kind: 'tie' | 'researcher'; evidence: 'human'; label: string };
export interface Knowledge { things: Thing[]; ties: Tie[] }

export interface Records {
  topics: (workId: Id) => readonly string[];
  nuggets: readonly Nugget[];
  links: readonly NuggetLink[];
  problems: readonly OpenProblem[];
  ideas: readonly Idea[];
  pages: readonly WikiPage[];
  /** Where the papers are that were merged into another. */
  merged: readonly { from: Id; to: Id }[];
  /** Whether a paper that was not asked for may stand there when one of them leads to it. */
  other: (workId: Id) => boolean;
}

/** Only what is connected to one of these papers is there; a topic only where two of them have it. */
export function knowledgeOf(papers: readonly Id[], r: Records): Knowledge {
  const here = new Set(papers);
  const things = new Map<Id, Thing>();
  const ties = new Map<string, Tie>();
  const tie = (from: Id, to: Id, label: string, kind: Tie['kind'] = 'tie') => {
    const id = `${kind}:${from}:${to}:${label}`;
    if (from !== to) ties.set(id, { id, from, to, kind, evidence: 'human', source: 'you', label });
  };

  const topics = new Map<string, { name: string; of: Set<Id> }>();
  for (const id of papers) for (const name of r.topics(id)) {
    const key = name.trim().toLowerCase();
    const t = topics.get(key) ?? { name: name.trim(), of: new Set<Id>() };
    if (key) topics.set(key, t);
    t.of.add(id);
  }
  for (const [key, t] of topics) {
    if (t.of.size < 2) continue;
    things.set(`topic:${key}`, { id: `topic:${key}`, kind: 'topic', title: t.name, opens: null });
    for (const id of t.of) tie(id, `topic:${key}`, 'is about');
  }

  for (const n of r.nuggets) {
    if (!here.has(n.workId)) continue;
    things.set(n.id, { id: n.id, kind: 'nugget', title: n.text, opens: { kind: 'paper', id: n.workId } });
    tie(n.id, n.workId, 'comes from');
  }
  for (const l of r.links) {
    const from = l.nuggetId ?? l.workId;
    if (l.target.kind === 'work' && here.has(l.workId) && (l.nuggetId === null || things.has(l.nuggetId)) && (here.has(l.target.id) || r.other(l.target.id))) tie(from, l.target.id, l.relation, 'researcher');
  }
  for (const p of r.problems) {
    const at = p.nuggetId && things.has(p.nuggetId) ? p.nuggetId : p.workId && here.has(p.workId) ? p.workId : null;
    if (!at || p.status === 'dropped') continue;
    things.set(p.id, { id: p.id, kind: 'problem', title: p.title, opens: { kind: 'problems', id: p.id } });
    tie(p.id, at, 'raised by');
  }
  for (const i of r.ideas) {
    const on = [...(i.nuggetIds ?? []).filter((id) => things.get(id)?.kind === 'nugget').map((id) => [id, 'builds on'] as const),
      ...(i.fromProblemId && things.has(i.fromProblemId) ? [[i.fromProblemId, 'began with'] as const] : []), ...i.linkedWorkIds.filter((id) => here.has(id)).map((id) => [id, 'is linked to'] as const)];
    if (!on.length) continue;
    things.set(i.id, { id: i.id, kind: 'idea', title: i.title, opens: { kind: 'idea', id: i.id } });
    for (const [to, how] of on) tie(i.id, to, how);
  }

  const now = new Map(r.merged.map((m) => [m.from, m.to]));
  const naming = r.pages.filter((p) => {
    const named = linksOf(p).flatMap((l) => paperOf(l.target) ?? []).map((id) => now.get(id) ?? id).filter((id) => here.has(id));
    for (const id of named) tie(p.id, id, 'names');
    return named.length > 0;
  });
  for (const p of naming) things.set(p.id, { id: p.id, kind: 'page', title: p.title, opens: { kind: 'wiki', id: p.id } });
  // Between pages that are there anyway: one that names no paper of these is not brought in by another page.
  for (const p of naming) for (const l of linksOf(p)) {
    const to = paperOf(l.target) === null ? findPageByTitle(r.pages, l.target, p.audience) : undefined;
    if (to && things.has(to.id)) tie(p.id, to.id, 'links to');
  }
  return { things: [...things.values()], ties: [...ties.values()] };
}
