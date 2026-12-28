import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { WhyNot } from '../components/WhyNot';
import { BookOpenCheck, ChevronLeft, ChevronRight, Compass, Dices, Download, ExternalLink, HardDrive, List, ListChecks, Map as MapIcon, Network, Plus, Search, ShieldCheck, Telescope, WifiOff, X } from 'lucide-react';
import type { ExternalWork, Id } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { Empty, Field, Pill, Segmented } from '../components/bits';
import { authorsShort, plural, STATUS_LABEL, yearLabel } from '../format';
import { CitationGraph } from '../graph/CitationGraph';
import { GraphList } from '../graph/GraphList';
import { drawable } from '../graph/layout';
import { LinksState } from '../graph/LinksState';
import { usePaperLinks } from '../graph/usePaperLinks';
import { isRemote, type RemoteCore } from '../../remote/remoteCore';
import { Area } from '../discover/Area';
import { Online } from '../discover/Online';
import { Triage } from '../discover/Triage';
import { useAsked } from '../discover/useAsked';
import '../graph/graph.css';

type Relation = ExternalWork['relation'];
type MainRelation = Exclude<Relation, 'outside-interests' | 'random-below-cut'>;

export const RELATIONS: { value: MainRelation; label: string }[] = [
  { value: 'reference', label: 'References of the seeds' },
  { value: 'citing', label: 'Papers citing the seeds' },
  { value: 'shared-reference', label: 'Shared references' },
  { value: 'same-author', label: 'Same authors' },
  { value: 'recent', label: 'Recent related work' },
];

const RELATION_SHORT: Record<Relation, string> = {
  reference: 'Reference',
  citing: 'Citing',
  'shared-reference': 'Shared refs',
  'same-author': 'Same author',
  recent: 'Recent',
  'outside-interests': 'Outside interests',
  'random-below-cut': 'Below the cut',
};

export const PAGE_SIZE = 8;

/**
 * Exactly what a discovery request sends: public identifiers of the seeds and
 * the relation names. Unpublished or identifier-less seeds are withheld.
 */
export function discoveryPayload(seeds: { id: Id; doi?: string; arxiv?: string; status: string; title: string }[], relations: MainRelation[]) {
  const sent = seeds.filter((s) => s.status !== 'unpublished' && (s.doi || s.arxiv));
  const withheld = seeds.filter((s) => !sent.includes(s));
  return {
    payload: { identifiers: sent.map((s) => (s.doi ? `doi:${s.doi}` : `arxiv:${s.arxiv}`)), relations, limit: 50 },
    sentIds: sent.map((s) => s.id),
    withheld: withheld.map((s) => ({ id: s.id, title: s.title, why: s.status === 'unpublished' ? 'unpublished' : 'no public identifier' })),
  };
}

/** The application searches at real services; the demonstration shows the same with simulated ones. */
export function DiscoverScreen({ params }: { params?: Record<string, string> }) {
  const core = useCore();
  return isRemote(core) ? <DiscoverHere core={core} params={params} /> : <DiscoverDemo params={params} />;
}

type Scope = 'local' | 'external' | 'triage';
const scopeOf = (s: string | undefined): Scope => (s === 'local' || s === 'triage' ? s : 'external');
const SCOPES: Record<Scope, string> = {
  local: 'Connections inside your library. Works offline; nothing leaves this computer.', triage: 'Which of many papers to read first. Works offline; nothing leaves this computer.', external: 'Papers you do not have yet. The first search of each kind shows what is sent before it goes; after that it stands above the results.',
};

/** The papers to start from, kept while the program runs: the reader comes back to them after looking at one. */
const begunWith = new WeakMap<object, Id[]>();

function DiscoverHere({ core, params }: { core: RemoteCore; params?: Record<string, string> | undefined }) {
  const snap = useSnap();
  const here = new Set(snap.works.map((w) => w.work.id));
  const [scope, setScope] = useState<Scope>(scopeOf(params?.scope));
  const [chosen, choose] = useState<Id[]>(() => (params?.seed ? params.seed.split(',').filter(Boolean) : begunWith.get(core) ?? []));
  const [picking, setPicking] = useState(false);
  useEffect(() => { if (params?.seed) choose(params.seed.split(',').filter(Boolean)); }, [params?.seed]);
  useEffect(() => { if (params?.scope) setScope(scopeOf(params.scope)); }, [params?.scope, params?.seed]);
  useEffect(() => { begunWith.set(core, chosen); }, [core, chosen]);
  const key = chosen.filter((id) => here.has(id)).join(' ');
  const seeds = useMemo(() => (key ? key.split(' ') : []), [key]);
  const seedList = <SeedList seeds={seeds} onChange={choose} onPick={() => setPicking(true)} empty="Add papers from your library, or select papers in a graph and choose “Discover from selection”." />;
  return (
    <div className="page">
      <header className="page-header">
        <h1>Discover</h1>
        <Segmented
          label="Where to look"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'local', label: <><HardDrive size={13} aria-hidden /> Local</>, title: 'Your library on this computer. Nothing is sent.' },
            { value: 'external', label: <><Telescope size={13} aria-hidden /> Outside</>, title: 'Scholarly services, Google Scholar, the internet or an agent.' },
            { value: 'triage', label: <><ListChecks size={13} aria-hidden /> Triage</>, title: 'Orders many papers of your library by how they fit what you read. Nothing is sent.' },
          ]}
        />
        <span className="subtitle">{SCOPES[scope]}</span>
      </header>
      <div className="page-body is-flush" style={{ flexDirection: 'row' }}>
        {scope === 'triage' ? <Triage /> : scope === 'local' ? (
          <>
            <aside className="graph-filters" style={{ width: 280 }} aria-label="Papers to start from">{seedList}</aside>
            <div className="graph-main"><LocalScope seeds={seeds} onPick={() => setPicking(true)} /></div>
          </>
        ) : <Online onPick={() => setPicking(true)} core={core} seeds={seeds} seedList={seedList} onLocal={() => setScope('local')} />}
      </div>
      {picking && <SeedPicker current={seeds} onClose={() => setPicking(false)} onPick={(ids) => { choose(ids); setPicking(false); }} />}
    </div>
  );
}

function SeedList({ seeds, onChange, onPick, empty }: { seeds: Id[]; onChange: (ids: Id[]) => void; onPick: () => void; empty: string }) {
  const snap = useSnap();
  const works = seeds.map((id) => snap.works.find((w) => w.work.id === id)).filter((w): w is NonNullable<typeof w> => !!w);
  return (
    <div className="field">
      <div className="row" style={{ marginBottom: 4 }}>
        <strong className="small">Papers to start from ({works.length})</strong>
        <span className="spacer" />
        <button type="button" className="btn btn-sm btn-ghost" onClick={onPick}><Plus size={13} aria-hidden /> Add papers</button>
      </div>
      {works.length === 0 ? <p className="muted small">{empty}</p> : (
        <div className="stack" style={{ gap: 4 }}>
          {works.map((w) => (
            <span key={w.work.id} className="seed-chip" title={w.work.title}>
              <span className="truncate">{w.work.title}</span>
              <button type="button" aria-label={`Remove ${w.work.title}`} onClick={() => onChange(seeds.filter((x) => x !== w.work.id))}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function DiscoverDemo({ params }: { params?: Record<string, string> | undefined }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [scope, setScope] = useState<'local' | 'external'>(params?.scope === 'local' ? 'local' : 'external');
  const [seeds, setSeeds] = useState<Id[]>(() => (params?.seed ? params.seed.split(',').filter(Boolean) : []));
  useEffect(() => {
    if (params?.seed) setSeeds(params.seed.split(',').filter(Boolean));
  }, [params?.seed]);
  useEffect(() => {
    if (params?.scope) setScope(params.scope === 'local' ? 'local' : 'external');
  }, [params?.scope, params?.seed]);
  const [relations, setRelations] = useState<MainRelation[]>(RELATIONS.map((r) => r.value));
  const [results, setResults] = useState<ExternalWork[] | null>(null);
  const [provider, setProvider] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Id[]>([]);
  const [view, setView] = useState<'list' | 'graph'>('list');
  const [sort, setSort] = useState<'score' | 'year' | 'citations'>('score');
  const [confirmed, setConfirmed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [importing, setImporting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [recipe, setRecipe] = useState(false);

  const seedLinks = usePaperLinks(seeds);
  const seedWorks = seeds.map((id) => snap.works.find((w) => w.work.id === id)).filter((w): w is NonNullable<typeof w> => !!w);
  const pay = discoveryPayload(seedWorks.map((w) => ({ id: w.work.id, doi: w.work.doi, arxiv: w.work.arxiv, status: w.work.status, title: w.work.title })), relations);
  const providers = Object.entries(snap.settings.discoveryProviders)
    .filter(([, on]) => on)
    .map(([k]) => PROVIDER_NAME[k] ?? k);

  const run = async () => {
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      const r = await core.discover(pay.sentIds, relations);
      setResults(r.results);
      setProvider(r.provider);
      setPage(0);
      setSelected([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const search = () => {
    if (!snap.sync.online) {
      setError('Discover needs a network connection. The Local scope works offline.');
      return;
    }
    if (!confirmed) setConfirming(true);
    else void run();
  };

  const main = useMemo(() => {
    const r = (results ?? []).filter((e) => e.relation !== 'outside-interests' && e.relation !== 'random-below-cut' && relations.includes(e.relation as MainRelation));
    return [...r].sort((a, b) => (sort === 'score' ? b.score - a.score : sort === 'year' ? (b.year ?? 0) - (a.year ?? 0) : (b.citationCount ?? 0) - (a.citationCount ?? 0)));
  }, [results, relations, sort]);
  const outside = (results ?? []).filter((e) => e.relation === 'outside-interests');
  const below = (results ?? []).filter((e) => e.relation === 'random-below-cut');
  const pages = Math.max(1, Math.ceil(main.length / PAGE_SIZE));
  const pageItems = main.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  const toggle = (id: Id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const allExternal = results ?? [];
  const selectedItems = allExternal.filter((e) => selected.includes(e.id));

  return (
    <div className="page">
      <header className="page-header">
        <h1>Discover</h1>
        <Segmented
          label="Where to look"
          value={scope}
          onChange={(v) => {
            setScope(v);
            setError(null);
          }}
          options={[
            { value: 'local', label: <><HardDrive size={13} aria-hidden /> Local</>, title: 'Your library on this computer. Nothing is sent.' },
            { value: 'external', label: <><Telescope size={13} aria-hidden /> Discover</>, title: 'Scholarly metadata providers. Sends public identifiers only.' },
          ]}
        />
        <span className="subtitle">{scope === 'local' ? 'Connections inside your library. Works offline; nothing leaves this computer.' : 'Find papers you do not have yet, around seed papers you choose.'}</span>
        <span className="spacer" />
        <button type="button" className="btn btn-ghost" onClick={() => setRecipe(true)}>
          <BookOpenCheck size={14} aria-hidden /> Survey recipe
        </button>
      </header>
      <div className="page-body is-flush" style={{ flexDirection: 'row' }}>
        <aside className="graph-filters" style={{ width: 280 }} aria-label="Seeds and filters">
          <div className="field">
            <div className="row" style={{ marginBottom: 4 }}>
              <strong className="small">Seed papers ({seedWorks.length})</strong>
              <span className="spacer" />
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPicking(true)}>
                <Plus size={13} aria-hidden /> Add
              </button>
            </div>
            {seedWorks.length === 0 ? (
              <p className="muted small">Pick papers from your library, or select papers in a graph and choose “Discover from selection”. Without seeds, Discover shows work around your recent reading.</p>
            ) : (
              <div className="stack" style={{ gap: 4 }}>
                {seedWorks.map((w) => (
                  <span key={w.work.id} className="seed-chip" title={w.work.title}>
                    <span className="truncate">{w.work.title}</span>
                    <button type="button" aria-label={`Remove seed ${w.work.title}`} onClick={() => setSeeds(seeds.filter((s) => s !== w.work.id))}>
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
          {scope === 'external' && (
            <>
              <fieldset className="field" style={{ border: 0, padding: 0 }}>
                <legend className="small" style={{ fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>
                  Relations
                </legend>
                {RELATIONS.map((r) => (
                  <label key={r.value} className="check">
                    <input type="checkbox" checked={relations.includes(r.value)} onChange={() => setRelations(relations.includes(r.value) ? relations.filter((x) => x !== r.value) : [...relations, r.value])} />
                    {r.label}
                  </label>
                ))}
                <p className="muted small" style={{ marginTop: 6 }}>
                  “Outside your interests” and “Random from below the cut” are always included, so ranking cannot quietly narrow what you see.
                </p>
              </fieldset>
              <div className="callout callout-info small" aria-label="What is sent">
                <ShieldCheck size={13} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
                <div>
                <strong>Sent:</strong> {pay.payload.identifiers.length ? plural(pay.payload.identifiers.length, 'public identifier') : 'no seed identifiers (recent-reading defaults)'} and the relations chosen, to {providers.join(', ') || 'no provider (all are off in Settings)'}.{' '}
                <strong>Never sent:</strong> notes, highlights, PDFs, AI content, private projects or titles.
                {pay.withheld.length > 0 && (
                  <div style={{ marginTop: 4 }}>
                    Withheld: {pay.withheld.map((w) => `“${w.title}” (${w.why})`).join(', ')}.
                  </div>
                )}
                </div>
              </div>
              <WhyNot when={!busy && (relations.length === 0 || providers.length === 0)} id="why-discover-284">{relations.length === 0 ? 'Tick at least one kind of link first.' : 'Tick at least one service first.'}</WhyNot>
              <button type="button" className="btn btn-primary" style={{ marginTop: 10, width: '100%' }} aria-describedby={(!busy && (relations.length === 0 || providers.length === 0)) ? 'why-discover-284' : undefined} disabled={busy || relations.length === 0 || providers.length === 0} onClick={search}>
                <Search size={14} aria-hidden /> {busy ? 'Searching…' : results ? 'Search again' : 'Search'}
              </button>
              {!snap.sync.online && (
                <p className="small" style={{ color: 'var(--warn)', marginTop: 6 }}>
                  <WifiOff size={12} aria-hidden /> You are offline.
                </p>
              )}
            </>
          )}
        </aside>
        <div className="graph-main">
          {scope === 'local' ? (
            <LocalScope seeds={seeds} onPick={() => setPicking(true)} />
          ) : (
            <>
              <div className="graph-toolbar" role="toolbar" aria-label="Results">
                <Segmented
                  label="Results view"
                  value={view}
                  onChange={setView}
                  options={[
                    { value: 'list', label: <><List size={13} aria-hidden /> List</> },
                    { value: 'graph', label: <><Network size={13} aria-hidden /> Graph</> },
                  ]}
                />
                <label className="row small">
                  Sort
                  <select className="select" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort results">
                    <option value="score">Triage score</option>
                    <option value="year">Newest</option>
                    <option value="citations">Most cited</option>
                  </select>
                </label>
                {provider && <span className="muted small">Source: {provider}</span>}
                <span className="spacer" />
                <span className="muted small" aria-live="polite">
                  {selected.length ? `${selected.length} selected` : ''}
                </span>
                <WhyNot when={selected.length === 0} id="why-discover-323">{'Tick the papers to import first.'}</WhyNot>
                <button type="button" className="btn btn-sm btn-primary" aria-describedby={(selected.length === 0) ? 'why-discover-323' : undefined} disabled={selected.length === 0} onClick={() => setImporting(true)}>
                  <Download size={13} aria-hidden /> Preview and import
                </button>
              </div>
              {error ? (
                <Empty
                  title="Discover is unavailable"
                  icon={<WifiOff size={22} />}
                  actions={
                    <button type="button" className="btn" onClick={() => { setScope('local'); setError(null); }}>
                      <HardDrive size={14} aria-hidden /> Use the Local scope
                    </button>
                  }
                >
                  <span role="alert">{error}</span> Nothing was sent. Your library, graph and reading all keep working.
                </Empty>
              ) : results === null ? (
                <Empty title="No search yet" icon={<Compass size={22} />} actions={<button type="button" className="btn" onClick={() => setPicking(true)}>Choose papers to start from</button>}>
                  Choose seeds and relations, then Search. You see exactly what is sent before the first request.
                </Empty>
              ) : view === 'graph' ? (
                <CitationGraph workIds={seeds} edges={seedLinks.edges.filter((e) => seeds.includes(e.from) && seeds.includes(e.to))} external={allExternal} selected={selected} onSelect={setSelected} onOpen={(id) => openOrPreview(id)} layout="network" label="Discovery graph" />
              ) : (
                <div className="scroll-y" style={{ flex: 1 }}>
                  <section aria-label="Ranked results">
                    {main.length === 0 ? (
                      <p className="muted" style={{ padding: 12 }}>
                        No ranked results for these seeds and relations. Try more relations, or other seeds.
                      </p>
                    ) : (
                      pageItems.map((e, i) => <ResultRow key={e.id} e={e} rank={page * PAGE_SIZE + i + 1} selected={selected.includes(e.id)} onToggle={() => toggle(e.id)} />)
                    )}
                    {main.length > PAGE_SIZE && (
                      <nav className="row" style={{ padding: 8, justifyContent: 'center' }} aria-label="Result pages">
                        <button type="button" className="btn btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page">
                          <ChevronLeft size={13} />
                        </button>
                        <span className="small">
                          Page {page + 1} of {pages} · {main.length} results
                        </span>
                        <button type="button" className="btn btn-sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} aria-label="Next page">
                          <ChevronRight size={13} />
                        </button>
                      </nav>
                    )}
                  </section>
                  <GuardSection title="Outside your interests" icon={<Compass size={14} aria-hidden />} note="Well-cited work far from your topics. Shown on every page of results." items={outside} selected={selected} toggle={toggle} />
                  <GuardSection title="Random from below the cut" icon={<Dices size={14} aria-hidden />} note="A random sample of lower-ranked results, so the ranking is checkable." items={below} selected={selected} toggle={toggle} />
                </div>
              )}
              {results && view === 'graph' && (
                <details style={{ borderTop: '1px solid var(--border)', maxHeight: 220, overflow: 'auto' }}>
                  <summary className="small" style={{ padding: '6px 10px', cursor: 'pointer' }}>
                    Graph as a list
                  </summary>
                  <GraphList workIds={seeds} edges={[]} external={allExternal} selected={selected} onSelect={setSelected} onOpen={(id) => openOrPreview(id)} />
                </details>
              )}
            </>
          )}
        </div>
      </div>
      {confirming && (
        <Dialog
          title="Send this request?"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setConfirmed(true);
                  void run();
                }}
              >
                Send and search
              </button>
            </>
          }
        >
          <p>
            Discover asks {providers.join(', ')} for related papers. This is the complete request body. In this prototype the providers are simulated and nothing leaves the computer.
          </p>
          <pre className="mono small" style={{ background: 'var(--surface-2)', padding: 10, borderRadius: 6, overflow: 'auto' }} aria-label="Request payload">
            {JSON.stringify(pay.payload, null, 2)}
          </pre>
          {pay.withheld.length > 0 && <p className="small">Not sent: {pay.withheld.map((w) => `“${w.title}” (${w.why})`).join(', ')}.</p>}
          <p className="muted small">You will not be asked again in this session. You can turn providers off in Settings.</p>
        </Dialog>
      )}
      {importing && <ImportDialog items={selectedItems} onClose={() => setImporting(false)} onDone={() => { setSelected([]); setImporting(false); void run(); }} />}
      {picking && <SeedPicker current={seeds} onClose={() => setPicking(false)} onPick={(ids) => { setSeeds(ids); setPicking(false); }} />}
      {recipe && (
        <SurveyRecipe
          onClose={() => setRecipe(false)}
          onApply={() => {
            setScope('external');
            setRelations(RELATIONS.map((r) => r.value));
            setSort('score');
            setRecipe(false);
          }}
        />
      )}
    </div>
  );

  function openOrPreview(id: Id) {
    const lib = snap.works.find((w) => w.work.id === id);
    if (lib) nav.openPaper(id);
    else {
      const ext = allExternal.find((e) => e.id === id);
      if (ext?.duplicateOf) nav.openPaper(ext.duplicateOf);
      else toggle(id);
    }
  }
}

const PROVIDER_NAME: Record<string, string> = { openalex: 'OpenAlex', crossref: 'Crossref', arxiv: 'arXiv', unpaywall: 'Unpaywall', semanticscholar: 'Semantic Scholar', dblp: 'DBLP' };

function ScoreBar({ score }: { score: number }) {
  return (
    <span className="row small" style={{ gap: 4 }} title="Triage score: how closely the paper fits the seeds and your reading. Simulated.">
      <span className="progress" style={{ width: 46 }} aria-hidden>
        <span style={{ width: `${Math.round(score * 100)}%` }} />
      </span>
      <span>Fit {score.toFixed(2)}</span>
    </span>
  );
}

function ResultRow({ e, rank, selected, onToggle }: { e: ExternalWork; rank?: number; selected: boolean; onToggle: () => void }) {
  const snap = useSnap();
  const nav = useNav();
  const dup = e.duplicateOf ? snap.works.find((w) => w.work.id === e.duplicateOf) : undefined;
  return (
    <div className={`result-item ${selected ? 'is-selected' : ''}`} data-result-id={e.id}>
      {rank !== undefined && <span className="result-rank">{rank}</span>}
      <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`Select ${e.title}`} style={{ marginTop: 3 }} />
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="result-title">{e.title}</div>
        <div className="result-meta">
          {authorsShort(e.authors)} · {e.year} · {e.venue} · {e.citationCount} citations
        </div>
        <div className="result-why">Why: {e.reason}</div>
        <div className="row-wrap" style={{ marginTop: 4 }}>
          <Pill tone="neutral">{RELATION_SHORT[e.relation]}</Pill>
          <Pill tone={e.openAccess === 'open' ? 'ok' : e.openAccess === 'closed' ? 'muted' : 'neutral'} title="Open access status from the provider">
            {e.openAccess === 'open' ? 'Open access' : e.openAccess === 'closed' ? 'Paywalled' : 'Access unknown'}
          </Pill>
          {dup && (
            <Pill tone="accent" title="This paper is already in your library; importing merges instead of duplicating.">
              In your library
            </Pill>
          )}
          <ScoreBar score={e.score} />
        </div>
      </div>
      {dup && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.openPaper(dup.work.id)}>
          <ExternalLink size={13} aria-hidden /> Open
        </button>
      )}
    </div>
  );
}

function GuardSection({ title, icon, note, items, selected, toggle }: { title: string; icon: ReactNode; note: string; items: ExternalWork[]; selected: Id[]; toggle: (id: Id) => void }) {
  return (
    <section className="guard-section" aria-label={title}>
      <header>
        {icon}
        <strong>{title}</strong>
        <Pill tone="muted">{items.length}</Pill>
        <span className="muted small">{note}</span>
      </header>
      {items.length === 0 ? <p className="muted small" style={{ padding: '0 10px 8px' }}>None for this search.</p> : items.map((e) => <ResultRow key={e.id} e={e} selected={selected.includes(e.id)} onToggle={() => toggle(e.id)} />)}
    </section>
  );
}

function ImportDialog({ items, onClose, onDone }: { items: ExternalWork[]; onClose: () => void; onDone: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const writable = snap.projects.filter((p) => snap.workspaces.find((w) => w.id === p.workspaceId)?.kind === 'personal' || snap.me.role !== 'viewer');
  const [projectId, setProjectId] = useState(writable[0]?.id ?? '');
  const [collectionId, setCollectionId] = useState('');
  const cols = snap.collections.filter((c) => c.projectId === projectId);
  const dups = items.filter((e) => e.duplicateOf);
  return (
    <Dialog
      title={`Import ${plural(items.length, 'paper')}`}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!projectId} id="why-discover-531">{'Choose a project first.'}</WhyNot>
          <button
            type="button"
            className="btn btn-primary"
            aria-describedby={(!projectId) ? 'why-discover-531' : undefined} disabled={!projectId}
            onClick={async () => {
              await core.importDiscovered(
                items.map((e) => e.id),
                { projectId, collectionId: collectionId || null },
              );
              onDone();
            }}
          >
            Import {items.length - dups.length}
            {dups.length ? `, merge ${dups.length}` : ''}
          </button>
        </>
      }
    >
      <div className="grid-2">
        <Field label="Project" htmlFor="di-proj">
          <select id="di-proj" className="select" value={projectId} onChange={(e) => { setProjectId(e.target.value); setCollectionId(''); }}>
            {writable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Folder" htmlFor="di-col">
          <select id="di-col" className="select" value={collectionId} onChange={(e) => setCollectionId(e.target.value)}>
            <option value="">No folder (project root)</option>
            {cols.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <table className="table" aria-label="Import preview">
        <thead>
          <tr>
            <th>Paper</th>
            <th>Year</th>
            <th>Action</th>
            <th>File</th>
          </tr>
        </thead>
        <tbody>
          {items.map((e) => (
            <tr key={e.id}>
              <td className="title-cell">{e.title}</td>
              <td>{e.year}</td>
              <td>{e.duplicateOf ? <Pill tone="accent">Merge with existing</Pill> : <Pill tone="ok">New</Pill>}</td>
              <td className="muted small">{e.openAccess === 'open' ? 'Source link; open PDF can be fetched later' : 'Source link only'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">Papers are imported as metadata with a source link. Citation keys are assigned once and stay stable. Nothing is shared beyond the chosen project.</p>
    </Dialog>
  );
}

function SeedPicker({ current, onClose, onPick }: { current: Id[]; onClose: () => void; onPick: (ids: Id[]) => void }) {
  const snap = useSnap();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Id[]>(current);
  const list = snap.works.filter((w) => !w.locked && (!q || w.work.title.toLowerCase().includes(q.toLowerCase()))).slice(0, 60);
  return (
    <Dialog
      title="Choose seed papers"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onPick(sel)}>
            Use {plural(sel.length, 'seed')}
          </button>
        </>
      }
    >
      <input className="input input-search" placeholder="Filter your library" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter your library" data-autofocus style={{ width: '100%', marginBottom: 8 }} />
      <div className="picker-list">
        {list.map((w) => (
          <label key={w.work.id} className="check" style={{ display: 'flex', padding: '4px 8px' }}>
            <input type="checkbox" checked={sel.includes(w.work.id)} onChange={() => setSel(sel.includes(w.work.id) ? sel.filter((x) => x !== w.work.id) : [...sel, w.work.id])} />
            <span className="truncate">{w.work.title}</span>
            <span className="muted small">{yearLabel(w.work.year)}</span>
          </label>
        ))}
      </div>
    </Dialog>
  );
}

function SurveyRecipe({ onClose, onApply }: { onClose: () => void; onApply: () => void }) {
  const snap = useSnap();
  const top = snap.settings.pass1Defaults.topFew;
  return (
    <Dialog
      title="Survey recipe: map a new area"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn btn-primary" onClick={onApply}>
            Set up Discover for a survey
          </button>
        </>
      }
    >
      <ol className="stack" style={{ paddingLeft: 18 }}>
        <li>Choose two or three seed papers you trust, ideally a recent survey and a well-cited original.</li>
        <li>Search with all relations: references give foundations, citing papers give follow-ups, shared references find the core.</li>
        <li>Triage by score, but read the “Outside your interests” and “Below the cut” items before deciding the field’s boundary.</li>
        <li>Import the keepers into a “Survey” folder of a project. Imports are metadata plus source links.</li>
        <li>Run Pass 1 on the top {top} by fit; skim titles and abstracts only.</li>
        <li>Open the project graph in Timeline layout to see eras, then pick papers for Pass 2.</li>
      </ol>
      <p className="muted small">This sets every relation on and sorts by triage score. You choose the seeds.</p>
    </Dialog>
  );
}

const NO_PAPERS: Id[] = [];
/** Local scope: neighbours of the seeds inside your library; no request is made. */
function LocalScope({ seeds, onPick }: { seeds: Id[]; onPick: () => void }) {
  const snap = useSnap();
  const nav = useNav();
  const core = useCore();
  const [selected, setSelected] = useState<Id[]>([]);
  const [shownAs, setShownAs] = useState<'links' | 'area'>('links');
  const area = useAsked(shownAs === 'area' ? seeds : NO_PAPERS, (ids) => core.surveyLibrary(ids));
  const links = usePaperLinks(seeds, 'around');
  const seedSet = new Set(seeds);
  const neighbours = new Map<Id, { reasons: Set<string>; weight: number }>();
  for (const e of links.edges) {
    const a = seedSet.has(e.from);
    const b = seedSet.has(e.to);
    if (a === b) continue;
    const other = a ? e.to : e.from;
    const reason = e.kind === 'cites' ? (a ? 'cited by a seed' : 'cites a seed') : e.kind === 'similar' ? 'computed similarity' : e.kind === 'researcher' ? `researcher link: ${e.label ?? 'related'}` : 'AI suggestion (pending)';
    const n = neighbours.get(other) ?? { reasons: new Set<string>(), weight: 0 };
    n.reasons.add(reason);
    n.weight += e.kind === 'cites' ? 2 : 1;
    neighbours.set(other, n);
  }
  const byId = useMemo(() => new Map(snap.works.map((w) => [w.work.id, w])), [snap.works]);
  const list = [...neighbours.entries()]
    .map(([id, n]) => ({ w: byId.get(id), ...n }))
    .filter((x): x is { w: NonNullable<typeof x.w>; reasons: Set<string>; weight: number } => !!x.w)
    .sort((a, b) => b.weight - a.weight || (b.w.work.citationCount ?? -1) - (a.w.work.citationCount ?? -1));
  const ids = [...seeds, ...list.map((x) => x.w.work.id)];
  // The links between the neighbours themselves are asked for too.
  const among = usePaperLinks(ids);
  const here = new Set(ids);
  const drawn = drawable(ids, among.edges.filter((e) => here.has(e.from) && here.has(e.to)));
  if (seeds.length === 0)
    return (
      <Empty title="Pick seed papers" icon={<HardDrive size={22} />} actions={<button type="button" className="btn btn-primary" onClick={onPick}>Choose papers</button>}>
        The Local scope shows how your seeds connect to the rest of your library: citations, similar papers and links researchers added. It uses only data on this computer and works offline.
      </Empty>
    );
  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div className="scroll-y" style={{ width: 360, borderRight: '1px solid var(--border)' }}>
        <div className="callout callout-ok small" style={{ margin: 8 }}>
          <Segmented label="Local view" value={shownAs} onChange={setShownAs} options={[{ value: 'links', label: <><Network size={13} aria-hidden /> Links</> }, { value: 'area', label: <><MapIcon size={13} aria-hidden /> Area</>, title: 'What these papers cite together, and who and where recurs' }]} />
          Local: {links.state === 'answered' ? `${plural(drawn.edges.length, 'link')} drawn; ${list.length ? `${plural(list.length, 'more paper')} of your library linked with yours` : 'no other paper of your library is linked with yours'}. ` : ''}Nothing was sent.
        </div>
        <LinksState links={links} />
        {shownAs === 'area' && (area.state === 'answered' ? <Area survey={area.value} seeds={seeds.length} onPick={onPick} paper={(id, title) => <button type="button" className="link-btn" onClick={() => nav.openPaper(id)}>{title || 'Untitled paper'}</button>} />
          : area.state === 'failed' ? <p className="callout callout-warn small" role="alert" style={{ margin: 8 }}>This could not be read: {area.why}</p> : <p className="muted small" role="status" style={{ padding: 12 }}>Looking at what they cite…</p>)}
        {shownAs === 'links' && list.map((x) => (
          <button key={x.w.work.id} type="button" className={`result-item ${selected.includes(x.w.work.id) ? 'is-selected' : ''}`} style={{ width: '100%', textAlign: 'left', border: 0, background: 'none' }} onClick={() => nav.openPaper(x.w.work.id)}>
            <span className="piece-badge">{STATUS_LABEL[x.w.reader?.status ?? 'unread'].short}</span>
            <span className="grow" style={{ minWidth: 0 }}>
              <span className="result-title" style={{ display: 'block' }}>
                {x.w.work.title}
              </span>
              <span className="result-why">{[...x.reasons].join(' · ')}</span>
            </span>
          </button>
        ))}
      </div>
      <CitationGraph workIds={drawn.workIds} edges={drawn.edges} selected={selected} onSelect={setSelected} onOpen={(id) => nav.openPaper(id)} layout="network" label="Local neighbourhood" />
    </div>
  );
}
