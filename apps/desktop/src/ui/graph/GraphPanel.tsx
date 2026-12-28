import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Compass, FileDown, List, Network, ExternalLink } from 'lucide-react';
import { knowledgeOf } from '@researchbase/domain/graph/knowledge';
import { authorLinks, MOST_COMPARED, venueLinks, wordLinks } from '@researchbase/domain/graph/shared';
import type { EdgeKind, Id, ReadingStatus } from '@researchbase/domain/types';
import { useSnap } from '../core';
import { useNav } from '../nav';
import { Segmented } from '../components/bits';
import { plural, STATUS_LABEL } from '../format';
import { ExportDialog } from '../dialogs/ExportDialog';
import { CitationGraph, LAYOUTS, type GraphLayout } from './CitationGraph';
import { GraphList } from './GraphList';
import { drawable, MOST_DRAWN } from './layout';
import { LinksState } from './LinksState';
import { usePaperLinks } from './usePaperLinks';
import { keys } from '../platformKeys';

const EDGE_KINDS: { kind: EdgeKind; label: string }[] = [
  { kind: 'cites', label: 'Citations' },
  { kind: 'author', label: 'Same author' },
  { kind: 'venue', label: 'Same venue' },
  { kind: 'similar', label: 'Computed similarity' },
  { kind: 'researcher', label: 'Researcher links' },
  { kind: 'ai-suggested', label: 'AI suggestions (pending)' },
];

/** What is chosen among the papers that are there: nothing yet. */
const ANY = { from: null as number | null, to: null as number | null, topic: '', project: '' };

/** What a layout shows, where its name does not say it; `one`: a single paper is selected. */
export const HINT: Partial<Record<GraphLayout, (one: boolean) => string>> = {
  radial: (one) => (one ? 'Around the selected paper.' : 'Around the paper with the most links. Select one to put it in the middle.'),
  lineage: (one) => `Left: what ${one ? 'the selected paper' : 'the paper with the most links'} builds on, step by step. Right: what builds on it. Citations and your “extends” links count.${one ? '' : ' Select a paper to follow its line.'}`,
  knowledge: () => 'Your papers with the topics they share, and your nuggets, open problems, ideas and wiki pages about them.',
};

/** What is drawn at first: of papers someone chose, every kind; of a whole library or project, what costs little and says much. */
const FIRST_KINDS = { chosen: ['cites', 'author', 'venue', 'similar', 'researcher', 'ai-suggested'], all: ['cites', 'author', 'researcher', 'ai-suggested'] } as const;

/**
 * Local-scope graph with filters, list view and selection actions. Uses only
 * data already on this computer: it makes no request (REQ-GRF-02). `chosen`: the papers are exactly those someone
 * selected (Run 4 W8), so every kind of link is shown at first.
 */
export function GraphPanel({ workIds, scope = '', scopeLabel, toolbarExtra, chosen: few = false }: { workIds: Id[]; scope?: string; scopeLabel: string; toolbarExtra?: ReactNode; chosen?: boolean }) {
  const snap = useSnap();
  const nav = useNav();
  const works = useMemo(() => { const ids = new Set(workIds); return snap.works.filter((w) => ids.has(w.work.id)); }, [snap.works, workIds]);
  const years = works.map((w) => w.work.year).filter((y): y is number => y !== null);
  const minY = years.length ? Math.min(...years) : 2000;
  const maxY = years.length ? Math.max(...years) : 2026;
  // Null: not chosen, so that papers added later are not left out by an older range.
  const [chosen, setChosen] = useState(ANY);
  const from = chosen.from ?? minY;
  const to = chosen.to ?? maxY;
  const [statuses, setStatuses] = useState<Set<ReadingStatus>>(new Set(Object.keys(STATUS_LABEL) as ReadingStatus[]));
  // What is computed is there only when it is asked for.
  const [kinds, setKinds] = useState<Set<EdgeKind>>(() => new Set(FIRST_KINDS[few ? 'chosen' : 'all']));
  // Only these papers turned on or off (review R4-2-02): the kinds of link start again; the view, the layout and the focus stay.
  const wasFew = useRef(few);
  useEffect(() => {
    if (wasFew.current === few) return;
    wasFew.current = few;
    setKinds(new Set(FIRST_KINDS[few ? 'chosen' : 'all']));
  }, [few]);
  const [minCites, setMinCites] = useState(0);
  const [words, setWords] = useState({ author: '', venue: '' });
  const { topic, project } = chosen;
  const [layout, setLayout] = useState<GraphLayout>('network');
  const [view, setView] = useState<'graph' | 'list'>('graph');
  const [picked, setSelected] = useState<Id[]>([]);
  const [exporting, setExporting] = useState(false);
  // Other papers are shown: what was chosen among the earlier ones goes. The view, the layout and the focus stay.
  const [of, setOf] = useState(scope);
  if (of !== scope) {
    setOf(scope);
    setChosen(ANY);
    setSelected([]);
  }

  const tagName = useMemo(() => new Map(snap.tags.map((t) => [t.id, t.name])), [snap.tags]);
  const topicsOf = (w: (typeof works)[number]) => [...w.work.topics, ...w.work.tags.flatMap((t) => tagName.get(t) ?? [])];
  const topics = useMemo(() => [...new Set(works.flatMap(topicsOf))].sort(), [works, tagName]); // eslint-disable-line react-hooks/exhaustive-deps
  const projects = snap.projects.filter((p) => works.some((w) => w.projectIds.includes(p.id)));
  const asked = useDeferredValue(words);
  const filteredIds = useMemo(() => {
    const has = (text: string, part: string) => !part.trim() || text.toLowerCase().includes(part.trim().toLowerCase());
    return works
      // A paper without a known year or citation count is not filtered out by those ranges.
      .filter((w) => (w.work.year === null || (w.work.year >= from && w.work.year <= to)) && (w.work.citationCount ?? minCites) >= minCites && statuses.has(w.reader?.status ?? 'unread')
        && has(w.work.authors.map((a) => `${a.given} ${a.family}`).join('\n'), asked.author) && has(w.work.venue, asked.venue)
        && (!topic || topicsOf(w).includes(topic)) && (!project || w.projectIds.includes(project)))
      .map((w) => w.work.id);
  }, [works, from, to, minCites, statuses, asked, topic, project, tagName]); // eslint-disable-line react-hooks/exhaustive-deps
  const links = usePaperLinks(workIds, kinds.has('similar') ? 'among' : 'no');
  // What the papers share without a reference list: their authors, venue and words (Run 4 W8). Worked out here; nothing is sent.
  const facts = useMemo(() => works.map((w) => ({ id: w.work.id, title: w.work.title, abstract: w.work.abstract, authors: w.work.authors, venue: w.work.venue })), [works]);
  const people = useMemo(() => (kinds.has('author') ? authorLinks(facts) : []), [facts, kinds]);
  const places = useMemo(() => (kinds.has('venue') ? venueLinks(facts) : []), [facts, kinds]);
  const alike = useMemo(() => (kinds.has('similar') ? wordLinks(facts) : []), [facts, kinds]);
  const all = useMemo(() => [...links.edges, ...people, ...places, ...alike], [links.edges, people, places, alike]);
  const scopeSet = useMemo(() => new Set(filteredIds), [filteredIds]);
  const inAll = useMemo(() => new Set(workIds), [workIds]);
  // A paper of the scope that a filter leaves out does not come back as a neighbour. Of chosen papers, no other paper is drawn at all.
  const edges = useMemo(() => all.filter((e) => kinds.has(e.kind) && (scopeSet.has(e.from) || scopeSet.has(e.to)) && [e.from, e.to].every((x) => scopeSet.has(x) || (!few && !inAll.has(x)))), [all, kinds, scopeSet, inAll, few]);
  const { nuggets, nuggetLinks, problems, ideas, wikiPages, mergedPapers } = snap;
  const about = useMemo(() => {
    if (layout !== 'knowledge') return undefined;
    const byId = new Map(snap.works.map((w) => [w.work.id, w]));
    return knowledgeOf(filteredIds, {
      topics: (id) => topicsOf(byId.get(id)!), nuggets, links: kinds.has('researcher') ? nuggetLinks : [], problems, ideas, pages: wikiPages, merged: mergedPapers, other: (id) => byId.has(id) && !inAll.has(id),
    });
  }, [layout, filteredIds, snap.works, tagName, nuggets, nuggetLinks, problems, ideas, wikiPages, mergedPapers, kinds, inAll]); // eslint-disable-line react-hooks/exhaustive-deps
  // There a link of the reader's goes out from the nugget it was made with, so it is not drawn between the papers as well;
  // one that was made from a paper outside this scope stays as it is, for that paper's nuggets are not there (review M43-05).
  const shown = useMemo(() => (about ? edges.filter((e) => e.kind !== 'researcher' || !scopeSet.has(e.from)) : edges), [about, edges, scopeSet]);
  // What was deleted since is not selected any more.
  const selected = useMemo(() => picked.filter((id) => snap.works.some((w) => w.work.id === id) || about?.things.some((t) => t.id === id)), [picked, snap.works, about]);
  const drawn = useMemo(() => {
    if (!about) return { ...drawable(filteredIds, edges), about };
    const d = drawable(filteredIds, [...shown, ...about.ties], MOST_DRAWN, true);
    const kept = new Set(d.edges.map((e) => e.id));
    const linked = new Set(d.edges.flatMap((e) => [e.from, e.to]));
    return { workIds: d.workIds, left: d.left, edges: shown.filter((e) => kept.has(e.id)), about: { things: about.things.filter((t) => linked.has(t.id)), ties: about.ties.filter((t) => kept.has(t.id)) } };
  }, [filteredIds, edges, shown, about]);
  const open = (id: Id) => {
    const to = about?.things.find((t) => t.id === id);
    if (!to) nav.openPaper(id);
    else if (to.opens?.kind === 'paper') nav.openPaper(to.opens.id);
    else if (to.opens?.kind === 'idea') nav.open({ kind: 'idea', ideaId: to.opens.id });
    else if (to.opens?.kind === 'wiki') nav.open({ kind: 'wiki', pageId: to.opens.id });
    else if (to.opens?.kind === 'problems') nav.goArea('ideas');
  };
  const choose = (l: GraphLayout) => {
    setLayout(l);
    // What is no paper is there in one layout only.
    if (l !== 'knowledge') setSelected((s) => s.filter((id) => snap.works.some((w) => w.work.id === id)));
  };
  const unknown = useMemo(() => { const l = new Set(links.listed); return filteredIds.filter((id) => !l.has(id)).length; }, [links.listed, filteredIds]);
  const selectedLibrary = selected.filter((id) => snap.works.some((w) => w.work.id === id));

  const toggleSet = <T,>(s: Set<T>, v: T, set: (x: Set<T>) => void) => {
    const n = new Set(s);
    if (n.has(v)) n.delete(v);
    else n.add(v);
    set(n);
  };

  return (
    <div className="graph-layout">
      <div className="graph-filters" aria-label="Graph filters">
        <div className="callout callout-ok small" style={{ marginBottom: 10 }}>
          Local: drawn from your library on this computer. Nothing is sent.
        </div>
        <div className="field">
          <label htmlFor="g-from">Years</label>
          <div className="row">
            <input id="g-from" className="input" type="number" style={{ width: 72 }} value={from} min={minY} max={to} onChange={(e) => setChosen((c) => ({ ...c, from: e.target.value ? Number(e.target.value) : null }))} aria-label="From year" />
            <span>–</span>
            <input className="input" type="number" style={{ width: 72 }} value={to} min={from} max={maxY} onChange={(e) => setChosen((c) => ({ ...c, to: e.target.value ? Number(e.target.value) : null }))} aria-label="To year" />
          </div>
        </div>
        {(['author', 'venue'] as const).map((k) => (
          <div key={k} className="field">
            <label htmlFor={`g-${k}`}>{k === 'author' ? 'Author' : 'Venue'}</label>
            <input id={`g-${k}`} className="input" value={words[k]} placeholder="any" onChange={(e) => setWords((w) => ({ ...w, [k]: e.target.value }))} />
          </div>
        ))}
        {topics.length > 0 && (
          <div className="field">
            <label htmlFor="g-topic">Topic or tag</label>
            <select id="g-topic" className="select" value={topic} onChange={(e) => setChosen((c) => ({ ...c, topic: e.target.value }))}>
              <option value="">any</option>
              {topics.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        )}
        {projects.length > 1 && (
          <div className="field">
            <label htmlFor="g-project">Also in project</label>
            <select id="g-project" className="select" value={project} onChange={(e) => setChosen((c) => ({ ...c, project: e.target.value }))}>
              <option value="">any</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        )}
        {/* Where no paper has a count there is nothing to choose by. */}
        {works.some((w) => w.work.citationCount != null) && (
          <div className="field">
            <label htmlFor="g-cites">Minimum citations: {minCites}</label>
            <input id="g-cites" type="range" min={0} max={300} step={10} value={minCites} onChange={(e) => setMinCites(Number(e.target.value))} />
          </div>
        )}
        <fieldset className="field" style={{ border: 0, padding: 0 }}>
          <legend className="small" style={{ fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>
            Links
          </legend>
          {/* AI suggestions are offered only when the core delivers any, i.e. when AI is on for this scope. */}
          {EDGE_KINDS.filter((k) => k.kind !== 'ai-suggested' || links.edges.some((e) => e.kind === 'ai-suggested')).map((k) => (
            <label key={k.kind} className="check">
              <input type="checkbox" checked={kinds.has(k.kind)} onChange={() => toggleSet(kinds, k.kind, setKinds)} />
              {k.label}
            </label>
          ))}
        </fieldset>
        <fieldset className="field" style={{ border: 0, padding: 0 }}>
          <legend className="small" style={{ fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>
            Reading status
          </legend>
          {(Object.keys(STATUS_LABEL) as ReadingStatus[]).map((s) => (
            <label key={s} className="check">
              <input type="checkbox" checked={statuses.has(s)} onChange={() => toggleSet(statuses, s, setStatuses)} />
              {STATUS_LABEL[s].label}
            </label>
          ))}
        </fieldset>
        <p className="muted small">
          {filteredIds.length} of {works.length} papers in {scopeLabel}.{links.state === 'answered' && ` ${plural(edges.length, 'link')}.`}
        </p>
        <LinksState links={links} />
        {kinds.has('similar') && works.length > MOST_COMPARED && (
          <p className="muted small">Words are compared among the first {MOST_COMPARED} papers only. Narrow the papers to compare all of them.</p>
        )}
        {links.state === 'answered' && unknown > 0 && (
          <p className="muted small">
            What {unknown === 1 ? 'one of these papers cites is' : `${unknown} of these papers cite is`} not known: {unknown === 1 ? 'its' : 'their'} reference list is not on this computer or could not be read. The list view names {unknown === 1 ? 'it' : 'them'}.
          </p>
        )}
      </div>
      <div className="graph-main">
        <div className="graph-toolbar" role="toolbar" aria-label="Graph actions">
          <select className="select" style={{ width: 'auto' }} aria-label="Layout" value={layout} onChange={(e) => choose(e.target.value as GraphLayout)}>
            {Object.entries(LAYOUTS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <Segmented
            label="View"
            value={view}
            onChange={setView}
            options={[
              { value: 'graph', label: <><Network size={13} aria-hidden /> Graph</> },
              { value: 'list', label: <><List size={13} aria-hidden /> List</> },
            ]}
          />
          {toolbarExtra}
          <span className="spacer" />
          {/* One width for both texts: a toolbar that wrapped differently once a node was selected moved the whole graph
              under the pointer, between the two clicks of a double-click (found on Linux, whose fonts are wider; D-130). */}
          <span className="muted small graph-selection-status" aria-live="polite">
            {selected.length ? `${selected.length} selected` : keys('Click, Ctrl+click or Space to select')}
          </span>
          <button type="button" className="btn btn-sm" disabled={selected.length !== 1 || about?.things.find((t) => t.id === selected[0])?.opens === null} onClick={() => selected[0] && open(selected[0])}>
            <ExternalLink size={13} aria-hidden /> Open
          </button>
          <button type="button" className="btn btn-sm" disabled={selectedLibrary.length === 0} onClick={() => setExporting(true)} title="Export BibTeX or TeX for the selected papers (graph selection export)">
            <FileDown size={13} aria-hidden /> Export selection
          </button>
          <button type="button" className="btn btn-sm" disabled={selectedLibrary.length === 0} onClick={() => nav.goArea('discover', { seed: selectedLibrary.join(',') })}>
            <Compass size={13} aria-hidden /> Discover from selection
          </button>
        </div>
        {HINT[layout] && <p className="graph-hint muted small">{HINT[layout](selected.length === 1)}</p>}
        {view === 'graph' && drawn.left > 0 && (
          <p className="callout small" role="status" style={{ margin: 8 }}>
            The {MOST_DRAWN} {about ? 'papers, notes and ideas' : 'papers'} with the most links are drawn; {plural(drawn.left, 'other')} {drawn.left === 1 ? 'is' : 'are'} in the list. Narrow the filters to see them here.
          </p>
        )}
        {about && about.things.length === 0 && (
          <p className="callout small" role="status" style={{ margin: 8 }}>
            Nothing is connected to these papers yet. A topic or tag that two of them share, a nugget, an open problem, an idea or a wiki page about one of them would stand here.
          </p>
        )}
        {view === 'graph' ? (
          <CitationGraph workIds={drawn.workIds} edges={drawn.edges} about={drawn.about} selected={selected} onSelect={setSelected} onOpen={open} layout={layout} label={`Citation graph of ${scopeLabel}`} />
        ) : (
          <GraphList workIds={filteredIds} edges={shown} about={about} layout={layout} selected={selected} onSelect={setSelected} onOpen={open} listed={links.state === 'answered' ? links.listed : undefined} />
        )}
      </div>
      {exporting && <ExportDialog workIds={selectedLibrary} onClose={() => setExporting(false)} title={`Export ${selectedLibrary.length} papers selected in the graph`} />}
    </div>
  );
}
