import { useEffect, useMemo, useState } from 'react';
import type { GroupLibraryView, GroupPaper } from '@researchbase/domain/groupLibrary';
import type { Id, ReadingStatus } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { paperMarks } from '@researchbase/domain/groupLibrary';
import { useSnap } from '../core';
import { plural } from '../format';
import { CitationGraph, LAYOUTS, type DrawnPaper, type GraphLayout } from '../graph/CitationGraph';
import { GraphList } from '../graph/GraphList';
import { HINT } from '../graph/GraphPanel';
import { drawable, MOST_DRAWN } from '../graph/layout';
import { LinksState } from '../graph/LinksState';
import type { KnownLinks } from '../graph/usePaperLinks';

type Links = KnownLinks & { mine: { paperId: Id; workId: Id }[] };
const ASKING: Links = { edges: [], listed: [], mine: [], state: 'asking' };
const ELSEWHERE = 'Elsewhere in this group';
/** A group's papers carry no topics, and what a person connected to papers is theirs, not the group's. */
const HERE = (['network', 'timeline', 'radial', 'authors', 'lineage'] as const) satisfies readonly GraphLayout[];

/** The papers of a group's project as a graph or its tables (REQ-GRF-09): only what this member sees, worked out on this computer. */
export function GroupGraph({ core, view, all, shown, as, selected, onSelect, onOpen }: {
  core: Pick<RemoteCore, 'groupLinks'>; view: GroupLibraryView;
  /** The papers of the place, and those of them that the search leaves. */
  all: readonly GroupPaper[]; shown: readonly GroupPaper[];
  as: 'graph' | 'list'; selected: ReadonlySet<Id>; onSelect: (ids: ReadonlySet<Id>) => void; onOpen: (p: GroupPaper) => void;
}) {
  const snap = useSnap();
  const [layout, setLayout] = useState<GraphLayout>('network');
  const [similar, setSimilar] = useState(false);
  const [links, setLinks] = useState(ASKING);
  // Which papers the person has copies of, and by which confirmed identifiers.
  const own = useMemo(() => snap.works.map((w) => (w.work.metadataReview ? '' : `${w.work.id} ${paperMarks(w.work)}`)).join('\n'), [snap.works]);
  useEffect(() => {
    let live = true;
    const put = (l: Links) => { if (live) setLinks(l); };
    core.groupLinks(view.workspaceId, similar).then((l) => put({ ...l, state: 'answered' }), (e: unknown) => put({ ...ASKING, state: 'failed', why: e instanceof Error ? e.message : String(e) }));
    return () => { live = false; };
  }, [core, view, similar, own, snap.groupPapers, snap.nuggetLinks, snap.citationsRev]);

  const papers = useMemo(() => {
    const status = new Map<Id, ReadingStatus>([...snap.works, ...(snap.groupPapers ?? [])].flatMap((w) => (w.reader && w.reader.status !== 'unread' ? [[w.work.id, w.reader.status] as const] : [])));
    const mine = new Map(links.mine.flatMap((m) => { const s = status.get(m.workId); return s ? [[m.paperId, s] as const] : []; }));
    return view.papers.map((p): DrawnPaper => ({ work: { ...p, title: p.title || 'Untitled paper', citationCount: null, topics: [], tags: [] }, reader: mine.has(p.id) ? { status: mine.get(p.id)! } : null }));
  }, [view.papers, links.mine, snap.works, snap.groupPapers]);
  const ids = useMemo(() => shown.map((p) => p.id), [shown]);
  // One that the search leaves out does not come back as a neighbour.
  const edges = useMemo(() => {
    const left = new Set(all.map((p) => p.id));
    for (const id of ids) left.delete(id);
    return links.edges.filter((e) => !left.has(e.from) && !left.has(e.to));
  }, [links.edges, all, ids]);
  const drawn = useMemo(() => drawable(ids, edges), [ids, edges]);
  // One from elsewhere in the group can be put in the middle as well; what is done with a selection is for the papers here.
  const chosen = useMemo(() => [...new Set([...ids, ...edges.flatMap((e) => [e.from, e.to])])].filter((id) => selected.has(id)), [ids, edges, selected]);
  const known = new Set(links.listed);
  const unknown = ids.filter((id) => !known.has(id)).length;
  const props = {
    papers, elsewhere: ELSEWHERE, selected: chosen, onSelect: (next: Id[]) => onSelect(new Set(next)),
    onOpen: (id: Id) => { const p = view.papers.find((x) => x.id === id); if (p) onOpen(p); },
  };
  return (
    <div className="graph-main" style={{ flex: 1 }}>
      <div className="graph-toolbar" role="toolbar" aria-label="Graph actions">
        <select className="select" style={{ width: 'auto' }} aria-label="Layout" value={layout} onChange={(e) => setLayout(e.target.value as GraphLayout)}>
          {HERE.map((id) => <option key={id} value={id}>{LAYOUTS[id]}</option>)}
        </select>
        <label className="check small"><input type="checkbox" checked={similar} onChange={(e) => setSimilar(e.target.checked)} /> Computed similarity</label>
        {links.state === 'answered' && <span className="muted small">{plural(edges.length, 'link')}. Worked out on this computer; nobody is told.</span>}
      </div>
      {HINT[layout] && <p className="graph-hint muted small">{HINT[layout](chosen.length === 1)}</p>}
      <LinksState links={links} />
      {links.state === 'answered' && unknown > 0 && (
        <p className="graph-hint muted small">
          What {unknown === 1 ? 'one of these papers cites is' : `${unknown} of these papers cite is`} not known here. It becomes known when its PDF is read on this computer, from the group or in your own library with its details confirmed, and has a reference list that can be recognised.
        </p>
      )}
      {as === 'graph' && drawn.left > 0 && (
        <p className="callout small" role="status" style={{ margin: 8 }}>The {MOST_DRAWN} papers with the most links are drawn; {plural(drawn.left, 'other')} {drawn.left === 1 ? 'is' : 'are'} in the list. Search to see them here.</p>
      )}
      {as === 'graph'
        ? <CitationGraph workIds={drawn.workIds} edges={drawn.edges} layout={layout} label="Graph of the group’s papers" {...props} />
        : <GraphList workIds={ids} edges={edges} layout={layout} listed={links.state === 'answered' ? links.listed : undefined} {...props} />}
    </div>
  );
}
