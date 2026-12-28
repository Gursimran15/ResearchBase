import { memo, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent, type WheelEvent } from 'react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import type { CoreSnapshot } from '@researchbase/domain/client';
import { THINGS, type Knowledge } from '@researchbase/domain/graph/knowledge';
import type { CitationEdge, ExternalWork, Id, ReaderState, Work } from '@researchbase/domain/types';
import { useSnap } from '../core';
import { STATUS_LABEL, yearLabel, citationsLabel } from '../format';
import { externalEdges, groupLayout, H, lineageLayout, nearestInDirection, networkLayout, radialLayout, THING_NAME, THING_SIGN, thingNodes, timelineLayout, W, type GraphEdge, type GraphNode, type Mark, type Positioned } from './layout';
import './graph.css';

/** What is drawn of a paper: one of the library, or of a group. */
export interface DrawnPaper {
  work: Pick<Work, 'id' | 'title' | 'year' | 'citationCount' | 'topics' | 'tags' | 'authors'>;
  reader: Pick<ReaderState, 'status'> | null;
}
const ELSEWHERE = 'Elsewhere in your library';

export interface GraphModel {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * Build the drawn model: works in scope (circles), other library works that an
 * edge touches (squares) and discovered papers (dashed diamonds, temporary).
 * With `about`, also what the reader connected to them.
 */
export function buildGraph(snap: { works: readonly DrawnPaper[] } & Pick<CoreSnapshot, 'tags'>, workIds: Id[], edges: CitationEdge[], external: ExternalWork[] = [], about?: Knowledge, elsewhere = ELSEWHERE): GraphModel {
  const scope = new Set(workIds);
  const byId = new Map(snap.works.map((w) => [w.work.id, w]));
  const tags = new Map(snap.tags.map((t) => [t.id, t.name]));
  const nodes = new Map<Id, GraphNode>();
  const addWork = (id: Id, kind: 'scope' | 'library') => {
    const w = byId.get(id);
    if (!w || nodes.has(id)) return;
    nodes.set(id, {
      id,
      title: w.work.title,
      year: w.work.year,
      citations: w.work.citationCount,
      kind,
      status: STATUS_LABEL[w.reader?.status ?? 'unread'].short,
      topic: w.work.topics[0] ?? tags.get(w.work.tags[0] ?? '') ?? 'other',
      author: w.work.authors[0]?.family ?? '',
      why: kind === 'scope' ? 'In this scope' : elsewhere,
    });
  };
  workIds.forEach((id) => addWork(id, 'scope'));
  const drawn: GraphEdge[] = [];
  for (const e of edges) {
    if (!scope.has(e.from) && !scope.has(e.to)) continue;
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    addWork(e.from, 'library');
    addWork(e.to, 'library');
    drawn.push({ ...e });
  }
  /** Found papers that are in the library are drawn as the library's, with the links that were found. */
  const own = new Map<Id, Id>();
  for (const x of external) {
    if (x.duplicateOf && byId.has(x.duplicateOf)) {
      own.set(x.id, x.duplicateOf);
      addWork(x.duplicateOf, 'library');
      continue;
    }
    nodes.set(x.id, { id: x.id, title: x.title, year: x.year, citations: x.citationCount, kind: 'external', status: '?', topic: x.topics[0] ?? 'other', author: x.authors[0]?.family ?? '', why: x.reason, duplicateOf: x.duplicateOf });
  }
  for (const found of externalEdges(external)) {
    const e = { ...found, from: own.get(found.from) ?? found.from, to: own.get(found.to) ?? found.to };
    if (e.from === e.to) continue;
    if (!nodes.has(e.from) || !nodes.has(e.to)) {
      // Connect to a library work even if it is outside the scope.
      if (byId.has(e.from)) addWork(e.from, 'library');
      if (byId.has(e.to)) addWork(e.to, 'library');
    }
    if (nodes.has(e.from) && nodes.has(e.to)) drawn.push(e);
  }
  if (about) {
    for (const n of thingNodes(about)) nodes.set(n.id, n);
    for (const t of about.ties) {
      for (const id of [t.from, t.to]) addWork(id, 'library');
      if (nodes.has(t.from) && nodes.has(t.to)) drawn.push(t);
    }
  }
  return { nodes: [...nodes.values()], edges: drawn };
}

export const EDGE_LABEL: Record<GraphEdge['kind'], string> = {
  cites: 'Cites',
  similar: 'Computed similarity',
  researcher: 'Researcher link',
  'ai-suggested': 'AI suggestion (pending)',
  author: 'Same author',
  venue: 'Same venue',
  discovery: 'Provider relation (not a citation)',
  tie: 'Connected by you',
};

const MATCHED = { doi: 'DOI', arxiv: 'arXiv identifier', title: 'title' } as const;

export function edgeDescription(e: GraphEdge): string {
  if (e.kind === 'cites') return e.evidence === 'reference-matched' ? `Cites (found in its reference list${e.by ? ` by ${MATCHED[e.by]}, page ${e.page}` : ''}${e.unchecked ? '; the details of the cited paper were read from its PDF and are not confirmed' : ''})` : 'Cites (provider-asserted, unverified)';
  if (e.kind === 'similar') return e.label ? `Computed similarity: ${e.label}` : `Similar (score ${e.score?.toFixed(2) ?? '?'}, ${e.source})`;
  if (e.kind === 'researcher') return `Researcher link: ${e.label ?? 'related'} (${e.source})`;
  if (e.kind === 'ai-suggested') return `AI suggestion, pending your check${e.label ? `: ${e.label}` : ''}`;
  if (e.kind === 'tie') return `${(e.label ?? '').replace(/^./, (c) => c.toUpperCase())}`;
  if (e.kind === 'author') return `Same author: ${e.label ?? ''} (not a citation)`;
  if (e.kind === 'venue') return `Same venue: ${e.label ?? ''} (not a citation)`;
  return `Provider relation: ${e.label ?? ''}`;
}

export const LAYOUTS = { network: 'Network', timeline: 'Timeline', radial: 'Around a paper', topics: 'By topic', authors: 'By first author', lineage: 'Line of research', knowledge: 'Knowledge' } as const;
export type GraphLayout = keyof typeof LAYOUTS;

interface Props {
  workIds: Id[];
  edges: CitationEdge[];
  external?: ExternalWork[];
  /** What the reader connected to the papers, in the knowledge layout. */
  about?: Knowledge;
  /** Other papers than the library's, and what one outside the scope is called. */
  papers?: readonly DrawnPaper[];
  elsewhere?: string;
  selected: Id[];
  onSelect: (ids: Id[]) => void;
  onOpen: (id: Id) => void;
  layout: GraphLayout;
  onExpand?: (id: Id) => void;
  label?: string;
}

/** Only the layouts around one paper depend on what is selected; the others keep their places. */
export const centreOf = (layout: GraphLayout | undefined, selected: readonly Id[]): Id | undefined => ((layout === 'radial' || layout === 'lineage') && selected.length === 1 ? selected[0] : undefined);

/** SVG citation graph (REQ-GRF-01/07/08/09). Shape and label carry state, not colour alone. */
export function CitationGraph({ workIds, edges, external, about, papers: drawn, elsewhere, selected, onSelect, onOpen, layout, onExpand, label = 'Citation graph' }: Props) {
  const snap = useSnap();
  const model = useMemo(() => buildGraph({ works: drawn ?? snap.works, tags: snap.tags }, workIds, edges, external, about, elsewhere), [drawn, snap.works, snap.tags, workIds, edges, external, about, elsewhere]);
  const papers = about ? model.nodes.filter((n) => !n.thing).length : model.nodes.length;
  const centre = centreOf(layout, selected);
  const positioned = useMemo(() => {
    const plain = { years: [] as number[], lanes: [] as string[], marks: [] as Mark[] };
    if (layout === 'timeline') return { ...plain, ...timelineLayout(model.nodes) };
    if (layout === 'radial') return { ...plain, ...radialLayout(model.nodes, model.edges, centre) };
    if (layout === 'lineage') return { ...plain, ...lineageLayout(model.nodes, model.edges, centre) };
    if (layout === 'topics') return { ...plain, ...groupLayout(model.nodes, (n) => (n.topic === 'other' ? 'no topic' : n.topic)) };
    if (layout === 'authors') return { ...plain, ...groupLayout(model.nodes, (n) => n.author || 'no author') };
    return { ...plain, nodes: networkLayout(model.nodes, model.edges) };
  }, [model, layout, centre]);
  const pos = useMemo(() => new Map(positioned.nodes.map((n) => [n.id, n])), [positioned]);
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const [focus, setFocus] = useState<Id | null>(null);
  const [hoverEdge, setHoverEdge] = useState<GraphEdge | null>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const sel = new Set(selected);

  const toggle = (id: Id, additive: boolean) => {
    if (additive) onSelect(sel.has(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    else onSelect(sel.size === 1 && sel.has(id) ? [] : [id]);
  };

  const zoom = (f: number) => setView((v) => ({ ...v, k: Math.max(0.4, Math.min(4, v.k * f)) }));
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12);
  };
  const onDown = (e: RPointerEvent) => {
    if ((e.target as Element).closest('.graph-node')) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: RPointerEvent) => {
    if (!drag.current || !svgRef.current) return;
    const r = svgRef.current.getBoundingClientRect();
    const scale = W / Math.max(1, r.width) / view.k;
    setView((v) => ({ ...v, x: drag.current!.vx - (e.clientX - drag.current!.x) * scale, y: drag.current!.vy - (e.clientY - drag.current!.y) * scale }));
  };
  const onUp = () => {
    drag.current = null;
  };

  const onKey = (e: KeyboardEvent) => {
    const cur = focus ?? positioned.nodes[0]?.id ?? null;
    if (!cur) return;
    const dirs: Record<string, 'left' | 'right' | 'up' | 'down'> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    if (dirs[e.key]) {
      const next = focus ? nearestInDirection(positioned.nodes, cur, dirs[e.key]!) : cur;
      if (next) setFocus(next);
    } else if (e.key === ' ') toggle(cur, true);
    else if (e.key === 'Enter') onOpen(cur);
    else if (e.key.toLowerCase() === 'e' && onExpand) onExpand(cur);
    else if (e.key === '+' || e.key === '=') zoom(1.2);
    else if (e.key === '-') zoom(1 / 1.2);
    else if (e.key === '0') setView({ k: 1, x: 0, y: 0 });
    else if (e.key === 'Escape') onSelect([]);
    else return;
    e.preventDefault();
  };

  // Moving or zooming the view changes neither of these, so hundreds of papers are not drawn again for it.
  const aside = useMemo(() => sideBySide(model.edges), [model.edges]);
  const edgeShapes = useMemo(() => (
    <g className="graph-edges">
      {model.edges.map((e) => {
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        if (!a || !b) return null;
        const pts = beside(shorten(a, b, 12), e.from < e.to ? aside.get(e.id)! : -aside.get(e.id)!);
        const cls = edgeClass(e);
        return (
          <g key={e.id} className={`graph-edge ${cls}`} onMouseEnter={() => setHoverEdge(e)} onMouseLeave={() => setHoverEdge(null)} data-edge-kind={e.kind} data-evidence={e.evidence}>
            <title>{edgeDescription(e)}</title>
            {e.kind === 'researcher' && <line x1={pts.x1} y1={pts.y1} x2={pts.x2} y2={pts.y2} className="edge-under" />}
            <line
              x1={pts.x1}
              y1={pts.y1}
              x2={pts.x2}
              y2={pts.y2}
              markerEnd={e.kind === 'cites' ? (e.evidence === 'reference-matched' ? 'url(#rb-arrow)' : 'url(#rb-arrow-hollow)') : e.kind === 'researcher' || e.kind === 'ai-suggested' ? 'url(#rb-arrow-hollow)' : undefined}
            />
            {e.kind === 'ai-suggested' && (
              <text x={(pts.x1 + pts.x2) / 2} y={(pts.y1 + pts.y2) / 2 - 4} className="edge-tag" textAnchor="middle">
                AI? pending
              </text>
            )}
            {e.kind === 'researcher' && e.label && (
              <text x={(pts.x1 + pts.x2) / 2} y={(pts.y1 + pts.y2) / 2 - 4} className="edge-tag" textAnchor="middle">
                {e.label}
              </text>
            )}
            <line x1={pts.x1} y1={pts.y1} x2={pts.x2} y2={pts.y2} className="edge-hit" />
          </g>
        );
      })}
    </g>
  ), [model.edges, pos, aside]);
  const acts = useRef({ toggle, onOpen });
  acts.current = { toggle, onOpen };
  const act = useMemo(() => ({
    click: (id: Id, additive: boolean) => { setFocus(id); acts.current.toggle(id, additive); },
    open: (id: Id) => acts.current.onOpen(id),
  }), []);

  const vbW = W / view.k;
  const vbH = H / view.k;
  const vb = `${(W - vbW) / 2 + view.x} ${(H - vbH) / 2 + view.y} ${vbW} ${vbH}`;
  const focused = focus ? pos.get(focus) : undefined;

  return (
    <div className="graph-canvas">
      {model.nodes.length === 0 ? (
        <div className="empty">
          <p className="empty-title">Nothing to draw</p>
          <div className="empty-text">No papers match the current scope and filters.</div>
        </div>
      ) : (
        <svg
          ref={svgRef}
          viewBox={vb}
          role="application"
          aria-label={`${label}: ${papers} papers, ${about ? `${model.nodes.length - papers} topics, notes and ideas, ` : ''}${model.edges.length} links. Arrow keys move between ${about ? 'them' : 'papers'}, Space selects, Enter opens${onExpand ? ', E expands' : ''}.`}
          tabIndex={0}
          onKeyDown={onKey}
          onFocus={() => !focus && setFocus(positioned.nodes[0]?.id ?? null)}
          onWheel={onWheel}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onClick={(e) => {
            if (!(e.target as Element).closest('.graph-node') && !e.ctrlKey && !e.metaKey && !e.shiftKey) onSelect([]);
          }}
          className="graph-svg"
        >
          <defs>
            <marker id="rb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" className="arrow-solid" />
            </marker>
            <marker id="rb-arrow-hollow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M1,1 L9,5 L1,9 z" className="arrow-hollow" />
            </marker>
          </defs>
          {layout === 'timeline' && (
            <g className="timeline-axis" aria-hidden>
              {positioned.lanes.map((lane, i) => {
                const laneH = (H - 80) / Math.max(1, positioned.lanes.length);
                return (
                  <g key={lane}>
                    <line x1={20} x2={W - 20} y1={50 + i * laneH} y2={50 + i * laneH} className="lane-line" />
                    <text x={22} y={50 + i * laneH + 14} className="lane-label">
                      {lane}
                    </text>
                  </g>
                );
              })}
              {positioned.years.map((y) => {
                const min = positioned.years[0]!;
                const span = Math.max(1, positioned.years[positioned.years.length - 1]! - min);
                const x = 90 + ((y - min) / span) * (W - 160);
                return (
                  <text key={y} x={x} y={H - 14} className="year-label" textAnchor="middle">
                    {y}
                  </text>
                );
              })}
            </g>
          )}
          {positioned.marks.length > 0 && (
            <g className="graph-marks" aria-hidden>
              {positioned.marks.map((m) => (
                <g key={m.text}>
                  {m.r !== undefined && <ellipse cx={m.x} cy={m.y} rx={m.r * 1.45} ry={m.r} className="ring-line" />}
                  <text x={m.x} y={m.r === undefined ? m.y : m.y - m.r - 4} className="lane-label" textAnchor="middle">{m.text}</text>
                </g>
              ))}
            </g>
          )}
          {edgeShapes}
          <g className="graph-nodes">
            {positioned.nodes.map((n) => (
              <NodeShape key={n.id} n={n} selected={sel.has(n.id)} focused={focus === n.id} act={act} />
            ))}
          </g>
          {focused && <circle cx={focused.x} cy={focused.y} r={19} className="focus-ring" aria-hidden />}
        </svg>
      )}
      {/* Beside the drawing and never over it: what lies over a paper cannot be clicked away. */}
      <div className="graph-foot">
      <GraphLegend hasExternal={(external?.length ?? 0) > 0} hasAi={edges.some((e) => e.kind === 'ai-suggested')} about={about} elsewhere={elsewhere} shared={(['author', 'venue'] as const).filter((k) => edges.some((e) => e.kind === k))} />
      <div className="graph-controls" role="toolbar" aria-label="Graph view">
        <button type="button" className="icon-btn" onClick={() => zoom(1.2)} aria-label="Zoom in" title="Zoom in (+)">
          <Plus size={14} />
        </button>
        <button type="button" className="icon-btn" onClick={() => zoom(1 / 1.2)} aria-label="Zoom out" title="Zoom out (−)">
          <Minus size={14} />
        </button>
        <button type="button" className="icon-btn" onClick={() => setView({ k: 1, x: 0, y: 0 })} aria-label="Fit" title="Fit (0)">
          <Maximize2 size={14} />
        </button>
      </div>
      </div>
      {hoverEdge && <div className="graph-edge-tip">{edgeDescription(hoverEdge)}</div>}
      <div className="sr-only" aria-live="polite">
        {focused ? `${focused.title}, ${focused.thing ? '' : `${yearLabel(focused.year)}, ${citationsLabel(focused.citations)} citations, `}${kindLabel(focused)}${sel.has(focused.id) ? ', selected' : ''}` : ''}
      </div>
    </div>
  );
}

function kindLabel({ kind: k, why }: GraphNode): string {
  return k === 'scope' ? 'in this scope' : k === 'library' ? why.replace(/^E/, 'e') : k === 'external' ? 'discovered, not imported' : THING_NAME[k].toLowerCase();
}

function edgeClass(e: GraphEdge): string {
  if (e.kind === 'cites') return e.evidence === 'reference-matched' ? 'edge-cites' : 'edge-asserted';
  if (e.kind === 'similar') return 'edge-similar';
  if (e.kind === 'researcher') return 'edge-researcher';
  if (e.kind === 'ai-suggested') return 'edge-ai';
  if (e.kind === 'tie') return 'edge-tie';
  if (e.kind === 'author') return 'edge-author';
  if (e.kind === 'venue') return 'edge-venue';
  return 'edge-discovery';
}

/** How far aside each link stands, so that several between the same two papers can all be seen. */
function sideBySide(edges: readonly GraphEdge[]): Map<Id, number> {
  const pairs = new Map<string, Id[]>();
  for (const e of edges) {
    const pair = e.from < e.to ? `${e.from} ${e.to}` : `${e.to} ${e.from}`;
    pairs.set(pair, [...(pairs.get(pair) ?? []), e.id]);
  }
  return new Map([...pairs.values()].flatMap((ids) => ids.map((id, i) => [id, (i - (ids.length - 1) / 2) * 8] as const)));
}

function beside(p: ReturnType<typeof shorten>, by: number) {
  const d = Math.max(1, Math.hypot(p.x2 - p.x1, p.y2 - p.y1));
  const [x, y] = [(-(p.y2 - p.y1) / d) * by, ((p.x2 - p.x1) / d) * by];
  return { x1: p.x1 + x, y1: p.y1 + y, x2: p.x2 + x, y2: p.y2 + y };
}

function shorten(a: { x: number; y: number }, b: { x: number; y: number }, r: number) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.max(1, Math.hypot(dx, dy));
  return { x1: a.x + (dx / d) * r, y1: a.y + (dy / d) * r, x2: b.x - (dx / d) * (r + 2), y2: b.y - (dy / d) * (r + 2) };
}

/** The outline of each kind that is no paper: none is like another, or like a paper. */
function corners(kind: GraphNode['kind'], x: number, y: number, r: number): string {
  const around = (n: number, from: number, by = r) => Array.from({ length: n }, (_, i) => { const a = from + (i / n) * 2 * Math.PI; return `${x + Math.cos(a) * by},${y + Math.sin(a) * by}`; }).join(' ');
  if (kind === 'topic') return around(6, 0);
  if (kind === 'nugget') return around(3, -Math.PI / 2, r * 1.25);
  if (kind === 'problem') return around(3, Math.PI / 2, r * 1.25);
  if (kind === 'idea') return around(5, -Math.PI / 2, r * 1.1);
  if (kind === 'page') return `${x - r * 0.7},${y - r} ${x + r * 0.35},${y - r} ${x + r * 0.7},${y - r * 0.6} ${x + r * 0.7},${y + r} ${x - r * 0.7},${y + r}`;
  return around(4, 0, r * 1.15);
}

const NodeShape = memo(function NodeShape({ n, selected, focused, act }: { n: Positioned; selected: boolean; focused: boolean; act: { click: (id: Id, additive: boolean) => void; open: (id: Id) => void } }) {
  // Where the number is not known the size is in between, and the words say so.
  const r = 9 + (n.citations == null ? 2.5 : Math.min(5, Math.log10(1 + n.citations) * 1.6));
  const shape =
    n.kind === 'scope' ? (
      <circle cx={n.x} cy={n.y} r={r} />
    ) : n.kind === 'library' ? (
      <rect x={n.x - r * 0.88} y={n.y - r * 0.88} width={r * 1.76} height={r * 1.76} rx={2} />
    ) : (
      <polygon points={corners(n.kind, n.x, n.y, r)} />
    );
  return (
    <g
      className={`graph-node node-${n.kind} ${selected ? 'is-selected' : ''} ${focused ? 'is-focused' : ''}`}
      data-node-id={n.id}
      data-node-kind={n.kind}
      onClick={(e) => {
        e.stopPropagation();
        act.click(n.id, e.ctrlKey || e.metaKey || e.shiftKey);
      }}
      onDoubleClick={() => act.open(n.id)}
    >
      <title>{n.thing ? `${n.title} · ${kindLabel(n)}` : `${n.title} (${yearLabel(n.year)}) · ${citationsLabel(n.citations)} citations · ${n.kind === 'library' ? '' : `${kindLabel(n)} · `}${n.why}${n.duplicateOf ? ' · already in your library' : ''}`}</title>
      {shape}
      <text x={n.x} y={n.y + 3.5} textAnchor="middle" className="node-status">
        {n.status}
      </text>
      <text x={n.x} y={n.y + r + 13} textAnchor="middle" className="node-label">
        {shortTitle(n.title)}
      </text>
      {selected && <text x={n.x + r + 2} y={n.y - r + 2} className="node-check" aria-hidden>
        ✓
      </text>}
    </g>
  );
});

function shortTitle(t: string): string {
  const head = t.split(':')[0]!;
  return head.length > 26 ? `${head.slice(0, 25)}…` : head;
}

/** Closed, it stays closed when the drawing is shown again. */
let legendOpen = true;

export function GraphLegend({ hasExternal, hasAi = true, about, elsewhere = ELSEWHERE, shared = [] }: { hasExternal: boolean; hasAi?: boolean; about?: Knowledge; elsewhere?: string; shared?: ('author' | 'venue')[] }) {
  return (
    <details className="graph-legend" open={legendOpen} onToggle={(e) => { legendOpen = e.currentTarget.open; }}>
      <summary className="small" style={{ cursor: 'pointer', fontWeight: 600 }}>Legend</summary>
      <div className="legend-rows">
      <div className="legend-row">
        <svg width="16" height="14" aria-hidden>
          <circle cx="8" cy="7" r="5.5" className="lg-scope" />
        </svg>
        In this scope
      </div>
      <div className="legend-row">
        <svg width="16" height="14" aria-hidden>
          <rect x="2.5" y="1.5" width="11" height="11" rx="2" className="lg-library" />
        </svg>
        {elsewhere}
      </div>
      {hasExternal && (
        <div className="legend-row">
          <svg width="16" height="14" aria-hidden>
            <polygon points="8,1 15,7 8,13 1,7" className="lg-external" />
          </svg>
          Discovered (temporary until imported)
        </div>
      )}
      <div className="legend-row">
        <svg width="28" height="10" aria-hidden>
          <line x1="1" y1="5" x2="22" y2="5" className="lg-line lg-cites" />
          <path d="M21,1 L27,5 L21,9 z" className="lg-arrow" />
        </svg>
        Cites, found in its reference list (arrow: citing → cited)
      </div>
      <div className="legend-row">
        <svg width="28" height="10" aria-hidden>
          <line x1="1" y1="5" x2="22" y2="5" className="lg-line lg-asserted" />
          <path d="M21,1.5 L27,5 L21,8.5 z" className="lg-arrow-hollow" />
        </svg>
        Cites, provider-asserted (unverified)
      </div>
      <div className="legend-row">
        <svg width="28" height="10" aria-hidden>
          <line x1="1" y1="5" x2="27" y2="5" className="lg-line lg-similar" />
        </svg>
        Computed similarity (not a citation)
      </div>
      <div className="legend-row">
        <svg width="28" height="10" aria-hidden>
          <line x1="1" y1="3.5" x2="27" y2="3.5" className="lg-line lg-researcher" />
          <line x1="1" y1="6.5" x2="27" y2="6.5" className="lg-line lg-researcher" />
        </svg>
        Researcher link (labelled)
      </div>
      {shared.map((k) => (
        <div key={k} className={`legend-row graph-edge edge-${k}`}>
          <svg width="28" height="10" aria-hidden>
            <line x1="1" y1="5" x2="27" y2="5" />
          </svg>
          {k === 'author' ? 'Same author (not a citation)' : 'Same venue (not a citation)'}
        </div>
      ))}
      {about && (
        <>
          {THINGS.filter((k) => about.things.some((t) => t.kind === k)).map((k) => (
            <div key={k} className={`legend-row graph-node node-${k}`}>
              <svg width="16" height="16" aria-hidden>
                <polygon points={corners(k, 8, 8, 6)} />
              </svg>
              {THING_NAME[k]} ({THING_SIGN[k]})
            </div>
          ))}
          <div className="legend-row graph-edge edge-tie">
            <svg width="28" height="10" aria-hidden>
              <line x1="1" y1="5" x2="27" y2="5" />
            </svg>
            Connected by you (point at it for how)
          </div>
        </>
      )}
      {hasAi && (
        <div className="legend-row">
          <svg width="28" height="10" aria-hidden>
            <line x1="1" y1="5" x2="27" y2="5" className="lg-line lg-ai" />
          </svg>
          AI suggestion, pending (“AI?”)
        </div>
      )}
      {hasExternal && (
        <div className="legend-row">
          <svg width="28" height="10" aria-hidden>
            <line x1="1" y1="5" x2="27" y2="5" className="lg-line lg-discovery" />
          </svg>
          Provider relation (same author, shared refs…)
        </div>
      )}
      <div className="legend-row muted">In the circle: {Object.values(STATUS_LABEL).map((s) => `${s.short} ${s.label.toLowerCase()}`).join(', ')}, ? not imported</div>
      </div>
    </details>
  );
}
