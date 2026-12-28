/**
 * Deterministic graph layouts for the citation graph (GRAPH_DESIGN.md).
 * Pure functions: the same input always gives the same positions, so a
 * graph does not jump between renders and tests are stable.
 */
import type { Knowledge, Thing, ThingKind } from '@researchbase/domain/graph/knowledge';
import type { CitationEdge, ExternalWork, Id } from '@researchbase/domain/types';

export type NodeKind = 'scope' | 'library' | 'external' | ThingKind;

export interface GraphNode {
  id: Id;
  title: string;
  year: number | null;
  citations: number | null;
  kind: NodeKind;
  /** Short reading-status mark (R, P1, –), or '?' for external. */
  status: string;
  topic: string;
  /** The first author as a list would name them, or ''. */
  author?: string;
  why: string;
  duplicateOf?: Id | null;
  /** Where it leads, for what is no paper. */
  thing?: Thing;
}

/** Edges drawn in the graph. 'discovery' is a provider relation that is not a citation. */
export interface GraphEdge {
  id: Id;
  from: Id;
  to: Id;
  kind: CitationEdge['kind'] | 'discovery' | 'tie';
  evidence: CitationEdge['evidence'] | 'relation';
  source: string;
  label?: string;
  score?: number;
  by?: CitationEdge['by'];
  page?: number;
  unchecked?: true;
}

export interface Positioned extends GraphNode {
  x: number;
  y: number;
}

export const W = 1000;
export const H = 640;
const GRAVITY = 1.0;

/** More papers than these cannot be told apart in a drawing. */
export const MOST_DRAWN = 300;

/**
 * Which papers are drawn: all, or the ones with the most links, those that were asked for before their neighbours. The
 * links are those between papers that are drawn. With `alike`, only the number of links counts.
 */
export function drawable<E extends { from: Id; to: Id }>(workIds: readonly Id[], edges: readonly E[], most = MOST_DRAWN, alike = false): { workIds: Id[]; edges: E[]; left: number } {
  const degree = new Map<Id, number>(workIds.map((id) => [id, 0]));
  for (const e of edges) for (const id of [e.from, e.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
  if (degree.size <= most) return { workIds: [...workIds], edges: [...edges], left: 0 };
  const scope = new Set(alike ? [] : workIds);
  const order = [...degree].sort(([a, n], [b, m]) => Number(scope.has(b)) - Number(scope.has(a)) || m - n || (a < b ? -1 : 1));
  const kept = new Set(order.slice(0, most).map(([id]) => id));
  const out = { workIds: workIds.filter((id) => kept.has(id)), edges: edges.filter((e) => kept.has(e.from) && kept.has(e.to)) };
  // What was not asked for stands there by its links alone: without one that is drawn it is left out, and counted.
  return { ...out, left: degree.size - new Set([...out.workIds, ...out.edges.flatMap((e) => [e.from, e.to])]).size };
}

/** Small seeded PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Fruchterman–Reingold style force layout with fixed iterations. */
export function networkLayout(input: GraphNode[], edges: GraphEdge[], iterations = 220): Positioned[] {
  const n = input.length;
  if (n === 0) return [];
  // Work in id order and seed each start position from the id, so input order never matters.
  const nodes = [...input].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const [x, y, dx, dy] = [new Float64Array(n), new Float64Array(n), new Float64Array(n), new Float64Array(n)] as const;
  nodes.forEach((node, i) => {
    const r = rng(hash(node.id));
    x[i] = W / 2 + (r() - 0.5) * W * 0.6;
    y[i] = H / 2 + (r() - 0.5) * H * 0.6;
  });
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const pulls = edges.flatMap((e) => {
    const [a, b] = [index.get(e.from), index.get(e.to)];
    return a === undefined || b === undefined || a === b ? [] : [{ a, b, f: e.kind === 'cites' || e.kind === 'researcher' || e.kind === 'ai-suggested' || e.kind === 'tie' ? 1 : e.kind === 'venue' ? 0.3 : 0.5 }];
  });
  const k = Math.sqrt((W * H) / n) * 0.62;
  let temp = W / 8;
  for (let it = 0; it < iterations; it++) {
    dx.fill(0);
    dy.fill(0);
    for (let i = 0; i < n; i++) {
      const [xi, yi] = [x[i]!, y[i]!];
      let [sx, sy] = [0, 0];
      for (let j = i + 1; j < n; j++) {
        let ex = xi - x[j]!;
        let ey = yi - y[j]!;
        let d2 = ex * ex + ey * ey;
        if (d2 < 0.0001) { ex = 0.5; ey = 0.5; d2 = 0.5; }
        const f = (k * k) / d2;
        sx += ex * f;
        sy += ey * f;
        dx[j]! -= ex * f;
        dy[j]! -= ey * f;
      }
      dx[i]! += sx;
      dy[i]! += sy;
    }
    for (const { a, b, f } of pulls) {
      const ex = x[a]! - x[b]!;
      const ey = y[a]! - y[b]!;
      const g = (Math.sqrt(ex * ex + ey * ey) / k) * f;
      dx[a]! -= ex * g;
      dy[a]! -= ey * g;
      dx[b]! += ex * g;
      dy[b]! += ey * g;
    }
    for (let i = 0; i < n; i++) {
      // Gentle pull to the centre keeps disconnected parts on screen.
      const ex = dx[i]! + (W / 2 - x[i]!) * GRAVITY;
      const ey = dy[i]! + (H / 2 - y[i]!) * GRAVITY * 1.4;
      const step = Math.min(1, temp / Math.max(0.01, Math.sqrt(ex * ex + ey * ey)));
      x[i] = Math.max(40, Math.min(W - 40, x[i]! + ex * step));
      y[i] = Math.max(30, Math.min(H - 30, y[i]! + ey * step));
    }
    temp *= 0.985;
  }
  return input.map((node) => ({ ...node, x: x[index.get(node.id)!]!, y: y[index.get(node.id)!]! }));
}

/** Timeline: x by year, y lanes by topic; collisions within a lane are stacked. */
export function timelineLayout(nodes: GraphNode[]): { nodes: Positioned[]; years: number[]; lanes: string[] } {
  if (nodes.length === 0) return { nodes: [], years: [], lanes: [] };
  // Papers without a known year stand in their own column left of the axis, not at an invented year.
  const years = nodes.map((n) => n.year).filter((y): y is number => y !== null);
  const min = years.length ? Math.min(...years) : 0;
  const max = years.length ? Math.max(...years) : 0;
  const lanes = [...new Set(nodes.map((n) => n.topic))].sort();
  const laneH = (H - 80) / Math.max(1, lanes.length);
  const span = Math.max(1, max - min);
  const used = new Map<string, number>();
  const out = [...nodes]
    .sort((a, b) => (a.year ?? -Infinity) - (b.year ?? -Infinity) || (b.citations ?? 0) - (a.citations ?? 0) || a.id.localeCompare(b.id))
    .map((n) => {
      const lane = lanes.indexOf(n.topic);
      const cellKey = `${lane}|${n.year ?? 'nd'}`;
      const k = used.get(cellKey) ?? 0;
      used.set(cellKey, k + 1);
      const x = n.year === null ? 40 + (k % 2) * 12 : 90 + ((n.year - min) / span) * (W - 160) + (k % 2) * 16;
      const y = 50 + lane * laneH + laneH / 2 + (k - 1) * Math.min(24, laneH / 3) * (k % 2 ? 1 : -1) * 0.8;
      return { ...n, x, y };
    });
  const ys: number[] = [];
  if (years.length) for (let y = min; y <= max; y++) ys.push(y);
  return { nodes: out, years: ys, lanes };
}

/** A name written into the drawing. */
export interface Mark { x: number; y: number; text: string; r?: number }

/** Papers that belong together stand together, the largest group first; each group is named with its number of papers. */
export function groupLayout(nodes: GraphNode[], of: (n: GraphNode) => string): { nodes: Positioned[]; marks: Mark[] } {
  const groups = new Map<string, GraphNode[]>();
  for (const n of [...nodes].sort((a, b) => (a.year ?? Infinity) - (b.year ?? Infinity) || (a.id < b.id ? -1 : 1))) groups.set(of(n), [...(groups.get(of(n)) ?? []), n]);
  const order = [...groups].sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b));
  const cols = Math.ceil(Math.sqrt((order.length * W) / H));
  const [cw, ch] = [W / Math.max(1, cols), H / Math.max(1, Math.ceil(order.length / Math.max(1, cols)))];
  const marks: Mark[] = [];
  const out = order.flatMap(([name, members], g) => {
    const [cx, cy] = [((g % cols) + 0.5) * cw, (Math.floor(g / cols) + 0.5) * ch + 8];
    marks.push({ x: cx, y: cy - ch / 2 + 10, text: `${name} (${members.length})` });
    // A spiral fills the place evenly, the oldest paper in the middle.
    const room = [cw / 2 - 18, ch / 2 - 26] as const;
    return members.map((n, i) => {
      const [r, a] = [Math.sqrt(i / members.length), i * 2.39996];
      return { ...n, x: cx + Math.cos(a) * r * Math.max(4, room[0]), y: cy + Math.sin(a) * r * Math.max(4, room[1]) };
    });
  });
  return { nodes: out, marks };
}

/** A layout around one paper; `where` says in words where each stands, for who reads the list instead. */
export interface Around { nodes: Positioned[]; marks: Mark[]; centre: Id | null; where?: Map<Id, string> }
const MIDDLE = 'in the middle';

/** One paper in the middle and around it, ring by ring, how many links away the others are; the last ring has no way to it. */
export function radialLayout(nodes: GraphNode[], edges: readonly Pick<GraphEdge, 'from' | 'to'>[], chosen?: Id): Around {
  const next = new Map<Id, Id[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) if (next.has(e.from) && next.has(e.to) && e.from !== e.to) { next.get(e.from)!.push(e.to); next.get(e.to)!.push(e.from); }
  const centre = chosen && next.has(chosen) ? chosen : [...next].sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))[0]?.[0] ?? null;
  if (centre === null) return { nodes: [], marks: [], centre };
  const rings: Id[][] = [[centre]];
  const seen = new Set([centre]);
  while (rings.at(-1)!.length) rings.push(rings.at(-1)!.flatMap((id) => [...next.get(id)!].sort()).filter((id) => !seen.has(id) && seen.add(id)));
  rings.pop();
  const linked = rings.length;
  const rest = nodes.map((n) => n.id).filter((id) => !seen.has(id)).sort();
  if (rest.length) rings.push(rest);
  const step = (H / 2 - 40) / Math.max(1, rings.length - 1);
  const at = new Map(rings.flatMap((ring, r) => ring.map((id, i) => {
    const a = (i / ring.length) * 2 * Math.PI - Math.PI / 2 + r * 0.3;
    return [id, { x: W / 2 + Math.cos(a) * r * step * 1.45, y: H / 2 + Math.sin(a) * r * step }] as const;
  })));
  const marks = rings.slice(1).map((_, i) => ({ x: W / 2, y: H / 2, r: (i + 1) * step, text: i + 1 < linked ? `${i + 1} ${i ? 'links' : 'link'} away` : 'not linked to it' }));
  const where = new Map(rings.flatMap((ring, r) => ring.map((id) => [id, r ? marks[r - 1]!.text : MIDDLE] as const)));
  return { nodes: nodes.map((n) => ({ ...n, ...at.get(n.id)! })), marks, centre, where };
}

/** What carries a line of research: a citation, or the reader's word that one paper extends another. */
const inLine = (e: Pick<GraphEdge, 'kind' | 'label'>) => e.kind === 'cites' || (e.kind === 'researcher' && /^extends\b/.test(e.label ?? ''));

/** One paper, to its left step by step what it builds on, to its right what builds on it; below, what is not in its line. */
export function lineageLayout(nodes: GraphNode[], edges: readonly Pick<GraphEdge, 'from' | 'to' | 'kind' | 'label'>[], chosen?: Id): Around {
  const [back, on] = [new Map<Id, Id[]>(nodes.map((n) => [n.id, []])), new Map<Id, Id[]>(nodes.map((n) => [n.id, []]))];
  for (const e of edges) if (inLine(e) && back.has(e.from) && back.has(e.to)) { back.get(e.from)!.push(e.to); on.get(e.to)!.push(e.from); }
  const links = (id: Id) => back.get(id)!.length + on.get(id)!.length;
  const centre = chosen && back.has(chosen) ? chosen : [...back.keys()].sort((a, b) => links(b) - links(a) || (a < b ? -1 : 1))[0] ?? null;
  if (centre === null) return { nodes: [], marks: [], centre };
  const seen = new Set([centre]);
  const steps = (by: Map<Id, Id[]>): Id[][] => {
    const out: Id[][] = [];
    for (let at = [centre]; (at = at.flatMap((id) => by.get(id)!).filter((id) => !seen.has(id) && seen.add(id))).length;) out.push(at);
    return out;
  };
  const [before, after] = [steps(back), steps(on)];
  const rest = nodes.map((n) => n.id).filter((id) => !seen.has(id)).sort();
  const at = new Map<Id, { x: number; y: number }>();
  const marks: Mark[] = [];
  const where = new Map<Id, string>([[centre, MIDDLE], ...rest.map((id) => [id, 'not in its line'] as const)]);
  const [top, floor] = [44, H - (rest.length ? 170 : 24)];
  const columns = [...before].reverse().concat([[centre]], after);
  const wide = (W - 160) / Math.max(1, columns.length - 1);
  const byYear = new Map(nodes.map((n) => [n.id, n.year ?? Infinity]));
  const place = (ids: Id[], x: number, room: number, y0: number, y1: number, high: number) => {
    const rows = Math.max(1, Math.floor((y1 - y0) / high));
    const files = Math.ceil(ids.length / rows);
    const gap = Math.min(40, room / files);
    [...ids].sort((a, b) => byYear.get(a)! - byYear.get(b)! || (a < b ? -1 : 1)).forEach((id, i) => {
      const [file, row] = [Math.floor(i / rows), i % rows];
      const inFile = Math.min(rows, ids.length - file * rows);
      at.set(id, { x: x + (file - (files - 1) / 2) * gap, y: y0 + ((row + 0.5) * (y1 - y0)) / inFile });
    });
  };
  columns.forEach((ids, i) => {
    const x = columns.length === 1 ? W / 2 : 80 + i * wide;
    const far = i - before.length;
    place(ids, x, wide * 0.7, top, floor, 34);
    if (!far) return;
    const text = `${Math.abs(far)} ${Math.abs(far) === 1 ? 'step' : 'steps'} ${far < 0 ? 'back' : 'on'}`;
    marks.push({ x, y: 26, text });
    for (const id of ids) where.set(id, text);
  });
  if (rest.length) {
    marks.push({ x: W / 2, y: H - 146, text: `not in its line (${rest.length})` });
    const across = Math.ceil(rest.length / Math.max(1, Math.ceil(rest.length / 24)));
    const down = Math.ceil(rest.length / across);
    rest.forEach((id, i) => at.set(id, { x: 60 + ((i % across) + 0.5) * ((W - 120) / across), y: H - 120 + (Math.floor(i / across) + 0.5) * (96 / down) }));
  }
  return { nodes: nodes.map((n) => ({ ...n, ...at.get(n.id)! })), marks, centre, where };
}

/** The sign of each thing beside papers, as the letters of a paper say how it was read. */
export const THING_SIGN: Record<ThingKind, string> = { topic: '#', nugget: 'N', problem: 'O', idea: 'I', page: 'W' };
export const THING_NAME: Record<ThingKind, string> = { topic: 'Topic', nugget: 'Nugget', problem: 'Open problem', idea: 'Idea', page: 'Wiki page' };
export const thingNodes = (k: Knowledge): GraphNode[] => k.things.map((t) => ({ id: t.id, title: t.title || 'Untitled', year: null, citations: null, kind: t.kind, status: THING_SIGN[t.kind], topic: 'other', why: THING_NAME[t.kind], thing: t }));

/** Synthesize drawn edges for discovered papers from their provider relation. */
export function externalEdges(external: ExternalWork[]): GraphEdge[] {
  const out: GraphEdge[] = [];
  for (const e of external) {
    for (const { to, how } of e.links ?? []) {
      const of = { source: e.source ?? 'Provider' };
      if (how === 'cited') out.push({ id: `x-${e.id}-${to}-${how}`, from: to, to: e.id, kind: 'cites', evidence: 'provider-asserted', ...of });
      else if (how === 'cites') out.push({ id: `x-${e.id}-${to}-${how}`, from: e.id, to, kind: 'cites', evidence: 'provider-asserted', ...of });
      else out.push({ id: `x-${e.id}-${to}-${how}`, from: e.id, to, kind: 'discovery', evidence: 'relation', label: how === 'shares' ? 'references in common' : 'same author', ...of });
    }
    for (const c of e.links ? [] : e.connectsTo) {
      if (e.relation === 'reference') out.push({ id: `x-${e.id}-${c}`, from: c, to: e.id, kind: 'cites', evidence: 'provider-asserted', source: __RB_DEMO__ ? 'Provider (simulated)' : 'Provider' });
      else if (e.relation === 'citing') out.push({ id: `x-${e.id}-${c}`, from: e.id, to: c, kind: 'cites', evidence: 'provider-asserted', source: __RB_DEMO__ ? 'Provider (simulated)' : 'Provider' });
      else out.push({ id: `x-${e.id}-${c}`, from: e.id, to: c, kind: 'discovery', evidence: 'relation', source: __RB_DEMO__ ? 'Provider (simulated)' : 'Provider', label: e.relation.replace(/-/g, ' ') });
    }
  }
  return out;
}

/** Nearest node in a direction from the current one, for arrow-key focus moves. */
export function nearestInDirection(nodes: { id: Id; x: number; y: number }[], fromId: Id, dir: 'left' | 'right' | 'up' | 'down'): Id | null {
  const from = nodes.find((n) => n.id === fromId);
  if (!from) return nodes[0]?.id ?? null;
  let best: { id: Id; score: number } | null = null;
  for (const n of nodes) {
    if (n.id === fromId) continue;
    const dx = n.x - from.x;
    const dy = n.y - from.y;
    const along = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
    const across = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    if (along <= 0) continue;
    const score = along + across * 2;
    if (!best || score < best.score) best = { id: n.id, score };
  }
  return best?.id ?? null;
}
