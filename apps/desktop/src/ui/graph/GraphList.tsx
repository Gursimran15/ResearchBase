import { citationsLabel, yearLabel } from '../format';
import { useMemo, useState } from 'react';
import type { Knowledge } from '@researchbase/domain/graph/knowledge';
import type { CitationEdge, ExternalWork, Id } from '@researchbase/domain/types';
import { useSnap } from '../core';
import { buildGraph, centreOf, edgeDescription, type DrawnPaper, type GraphLayout } from './CitationGraph';
import { lineageLayout, radialLayout } from './layout';

/** So many rows at first; thousands would hold the window. */
const ROWS = 200;

/** The graph as tables: same nodes, edges, selection and actions (REQ-GRF-08, REQ-UX-03). */
export function GraphList({
  workIds,
  edges,
  external,
  about,
  papers,
  elsewhere,
  selected,
  onSelect,
  onOpen,
  listed,
  layout,
}: {
  workIds: Id[];
  edges: CitationEdge[];
  external?: ExternalWork[];
  about?: Knowledge;
  papers?: readonly DrawnPaper[];
  elsewhere?: string;
  selected: Id[];
  onSelect: (ids: Id[]) => void;
  onOpen: (id: Id) => void;
  /** Papers whose own reference list was read. Without it nothing is said about that. */
  listed?: readonly Id[];
  /** Of a layout around one paper, the list says where each paper stands. */
  layout?: GraphLayout;
}) {
  const snap = useSnap();
  const model = useMemo(() => buildGraph({ works: papers ?? snap.works, tags: snap.tags }, workIds, edges, external, about, elsewhere), [snap, papers, workIds, edges, external, about, elsewhere]);
  const title = new Map(model.nodes.map((n) => [n.id, n.title]));
  const sel = new Set(selected);
  const toggle = (id: Id) => onSelect(sel.has(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  const degree = useMemo(() => {
    const n = new Map<Id, number>();
    for (const e of model.edges) for (const id of [e.from, e.to]) n.set(id, (n.get(id) ?? 0) + 1);
    return n;
  }, [model.edges]);
  const known = useMemo(() => listed && new Set(listed), [listed]);
  const things = useMemo(() => model.nodes.filter((n) => n.thing), [model.nodes]);
  const nodes = useMemo(() => model.nodes.filter((n) => !n.thing).sort((a, b) => (a.year ?? -1) - (b.year ?? -1)), [model.nodes]);
  const centre = centreOf(layout, selected);
  const where = useMemo(() => (layout === 'radial' ? radialLayout(nodes, model.edges, centre) : layout === 'lineage' ? lineageLayout(nodes, model.edges, centre) : null)?.where, [layout, nodes, model.edges, centre]);
  const [rows, setRows] = useState(ROWS);
  const more = (n: number, of: string) => (n > rows ? <p style={{ padding: '8px 16px' }}><button type="button" className="btn btn-sm" onClick={() => setRows((r) => r + ROWS)}>Show more {of} ({n - rows} left)</button></p> : null);
  return (
    <div className="graph-list scroll-y">
      <table className="table" aria-label="Papers in the graph">
        <thead>
          <tr>
            <th style={{ width: 32 }}>
              <span className="sr-only">Selected</span>
            </th>
            <th>Title</th>
            <th>Year</th>
            <th>Citations</th>
            <th>Where</th>
            <th>Status</th>
            <th>Links</th>
            {known && <th title="Whether the paper's own reference list could be read on this computer">Its references</th>}
            {where && <th>Place</th>}
            <th>Why shown</th>
          </tr>
        </thead>
        <tbody>
          {nodes.slice(0, rows).map((n) => (
              <tr
                key={n.id}
                className={sel.has(n.id) ? 'is-selected' : ''}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === ' ') {
                    e.preventDefault();
                    toggle(n.id);
                  } else if (e.key === 'Enter') onOpen(n.id);
                }}
                onDoubleClick={() => onOpen(n.id)}
              >
                <td>
                  <input type="checkbox" checked={sel.has(n.id)} onChange={() => toggle(n.id)} aria-label={`Select ${n.title}`} />
                </td>
                <td className="title-cell">{n.title}</td>
                <td>{yearLabel(n.year)}</td>
                <td>{citationsLabel(n.citations)}</td>
                <td>{n.kind === 'scope' ? 'In this scope' : n.kind === 'library' ? (elsewhere ?? 'Your library') : 'Discovered'}</td>
                <td>{n.status}</td>
                <td>{degree.get(n.id) ?? 0}</td>
                {known && <td className="muted">{n.kind !== 'scope' ? '' : known.has(n.id) ? 'read' : 'unknown'}</td>}
                {where && <td>{where.get(n.id)}</td>}
                <td className="muted">{n.why}</td>
              </tr>
            ))}
        </tbody>
      </table>
      {more(nodes.length, 'papers')}
      {things.length > 0 && (
        <table className="table" aria-label="Topics, notes and ideas in the graph" style={{ marginTop: 16 }}>
          <thead>
            <tr>
              <th>What</th>
              <th>Title</th>
              <th>Links</th>
              <th><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody>
            {things.slice(0, rows).map((n) => (
              <tr key={n.id}>
                <td>{n.why}</td>
                <td className="title-cell">{n.title}</td>
                <td>{degree.get(n.id) ?? 0}</td>
                <td>{n.thing!.opens && <button type="button" className="btn btn-sm" aria-label={`Open ${n.title}`} onClick={() => onOpen(n.id)}>Open</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {more(things.length, 'topics, notes and ideas')}
      <table className="table" aria-label="Links in the graph" style={{ marginTop: 16 }}>
        <thead>
          <tr>
            <th>From</th>
            <th>Relation</th>
            <th>To</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {model.edges.slice(0, rows).map((e) => (
            <tr key={e.id}>
              <td className="title-cell">{title.get(e.from)}</td>
              <td>{edgeDescription(e)}</td>
              <td className="title-cell">{title.get(e.to)}</td>
              <td className="muted">{e.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {more(model.edges.length, 'links')}
    </div>
  );
}
