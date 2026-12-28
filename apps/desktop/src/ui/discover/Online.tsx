import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { WhyNot } from '../components/WhyNot';
import { Compass, Download, ExternalLink, Globe, List, Map as MapIcon, Network, Search, Square } from 'lucide-react';
import type { DiscoveryAsk, DiscoveryBudget, DiscoveryPreview, FoundView, NamedView, ReferencePlanView } from '@researchbase/domain/client';
import type { NetworkLogLine } from '@researchbase/domain/netLog';
import { awaitsStatus, isPublic } from '@researchbase/domain/ai/privacy';
import { belowCut } from '@researchbase/domain/discovery/rank';
import { IN_BROWSER, LONGEST_ADDRESS } from '@researchbase/domain/discovery/web';
import type { ExternalWork, Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { Empty, Pill, Segmented } from '../components/bits';
import { CheckDetailsDialog } from '../dialogs/CheckDetailsDialog';
import { IdentifierLookup } from '../dialogs/IdentifierDialog';
import { ReferencesImport } from '../dialogs/ReferencesDialog';
import { StatusDialog } from '../dialogs/StatusDialog';
import { authorsShort, plural } from '../format';
import { CitationGraph } from '../graph/CitationGraph';
import { GraphList } from '../graph/GraphList';
import { useSender } from '../reader/SendDialog';
import { Area } from './Area';
import { Guards } from './Guard';
import { OpenCopy } from './OpenCopy';
import { RELATIONS_OF, searchesOf, useSearches, type OneSearch, type SearchStore, type Sent, type Way } from './searches';

export type Where = Way | 'web';
export const WAYS: { value: Where; label: string }[] = [
  { value: 'around', label: 'Around papers' },
  { value: 'words', label: 'By words' },
  { value: 'web', label: 'Scholar and the internet' },
  { value: 'agent', label: 'Ask an agent' },
];
/** So many rows at first; the rest are one click away. */
const ROWS = 50;
const doiUrl = (f: Pick<FoundView, 'doi' | 'arxiv'>) => (f.doi ? `https://doi.org/${encodeURIComponent(f.doi).replace(/%2F/g, '/')}` : f.arxiv ? `https://arxiv.org/abs/${f.arxiv}` : null);
/** Why a paper is there, as a sentence: the reasons begin with what they say of it. */
const whySentence = (reasons: readonly string[]) => { const s = named(reasons); return s.charAt(0).toUpperCase() + s.slice(1); };
const named = (xs: readonly string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** Searches outside the library (REQ-GRF-03 to 06, 11, 13 to 15): what is asked on the left, what came on the right. */
export function Online({ core, seeds, seedList, onLocal, onPick }: { onPick: () => void; core: RemoteCore; seeds: Id[]; seedList: ReactNode; onLocal: () => void }) {
  const store = searchesOf(core);
  const s = useSearches(store);
  const [way, setWay] = useState<Where>('around');
  const [plan, setPlan] = useState<ReferencePlanView | null>(null);
  const [identifier, setIdentifier] = useState<string | null>(null);
  const one = way === 'web' ? null : s[way];
  return (
    <>
      <aside className="graph-filters" style={{ width: 300 }} aria-label="What to ask">
        <div className="field">
          <label htmlFor="disc-way">How to search</label>
          <select id="disc-way" className="select" value={way} onChange={(e) => setWay(e.target.value as Where)}>
            {WAYS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
          </select>
        </div>
        {way === 'around' && <Around core={core} store={store} seeds={seeds} seedList={seedList} onWords={() => setWay('words')} onLocal={onLocal} />}
        {way === 'words' && <Words core={core} store={store} />}
        {way === 'web' && <Web core={core} store={store} onPlan={setPlan} />}
        {way === 'agent' && <Agent core={core} store={store} seeds={seeds} seedList={seedList} />}
      </aside>
      <div className="graph-main">
        {way === 'web' ? <WebPages store={store} onIdentifier={setIdentifier} /> : <Results key={way} core={core} store={store} way={way} one={one!} seeds={seeds} onPlan={setPlan} onPick={onPick} />}
      </div>
      {plan && <ReferencesImport core={core} given={plan} onClose={() => { setPlan(null); for (const w of ['around', 'words', 'agent'] as const) void store.see(w); }} />}
      {identifier !== null && <IdentifierLookup core={core} initial={identifier} onClose={() => setIdentifier(null)} />}
    </>
  );
}

/** What was agreed to once is not asked again while the program runs; what is sent is always said beside the button. */
const agreed = new WeakMap<object, Set<string>>();

/** Every search passes here: the core says what would go and to whom, and the reader sees it before it goes. */
export function useAsk(core: RemoteCore, store: SearchStore): { ask: (a: DiscoveryAsk) => void; asking: ReactNode; problem: string; busy: boolean; unnamed: { id: Id; title: string }[] } {
  const [shown, setShown] = useState<{ way: 'around' | 'words'; p: Sent } | null>(null);
  const [problem, setProblem] = useState('');
  const [unnamed, setUnnamed] = useState<{ id: Id; title: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const ask = (a: DiscoveryAsk) => {
    setBusy(true);
    setProblem('');
    setUnnamed([]);
    core.previewDiscovery(a).then((p: DiscoveryPreview) => {
      setUnnamed((p.withheld ?? []).flatMap((w) => (w.named ? [{ id: w.named, title: w.title }] : [])));
      if (!p.ok) setProblem([p.reason, ...(p.withheld ?? []).map((w) => `“${w.title}”: ${w.why}.`)].join(' '));
      else if (agreed.get(core)?.has(a.kind)) void store.run(a.kind, p);
      else setShown({ way: a.kind, p });
    }, (e: unknown) => setProblem(e instanceof Error ? e.message : 'This could not be prepared.')).finally(() => setBusy(false));
  };
  return {
    ask, problem, busy, unnamed,
    asking: shown && (
      <Dialog
        title="Before it is sent"
        onClose={() => setShown(null)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setShown(null)}>Do not send</button>
            <button type="button" className="btn btn-primary" data-autofocus onClick={() => { const a = agreed.get(core) ?? new Set(); agreed.set(core, a.add(shown.way)); setShown(null); void store.run(shown.way, shown.p); }}>Send and search</button>
          </>
        }
      >
        <div className="stack">
          <p>This goes to {named(shown.p.to.map((t) => `${t.name} (${t.host})`))}:</p>
          <SentList p={shown.p} />
          <p className="small muted">Nothing else of your library goes with it. The services see your internet address, as any website does. What they find is kept in memory until you import it or close ResearchBase. Further searches of this kind do not ask again until then.</p>
        </div>
      </Dialog>
    ),
  };
}

function SentList({ p }: { p: Sent }) {
  return (
    <>
      <ul className="small mono" aria-label="What is sent" style={{ margin: 0, overflowWrap: 'anywhere' }}>
        {p.words !== null ? <li>{p.words}</li> : p.identifiers.map((i) => <li key={i.value} title={i.title}>{i.value}</li>)}
      </ul>
      {p.withheld.length > 0 && (
        <div className="small">
          Not sent:
          <ul aria-label="What is not sent" style={{ margin: 0 }}>{p.withheld.map((w, i) => <li key={i}>“{w.title}”: {w.why}</li>)}</ul>
        </div>
      )}
    </>
  );
}

function Around({ core, store, seeds, seedList, onWords, onLocal }: { core: RemoteCore; store: SearchStore; seeds: Id[]; seedList: ReactNode; onWords: () => void; onLocal: () => void }) {
  const { relations } = useSearches(store);
  const { ask, asking, problem, busy, unnamed } = useAsk(core, store);
  const [lookUp, setLookUp] = useState<Id[] | null>(null);
  const { works } = useSnap();
  // A title can give away unpublished work: it is filled in only where a person said that the paper is public (M52-04).
  const byWords = ({ id, title }: { id: Id; title: string }) => {
    const work = works.find((w) => w.work.id === id)?.work;
    store.set(work && isPublic(work) ? { text: title.slice(0, 300), unfilled: '' } : { text: '', unfilled: title });
    onWords();
  };
  return (
    <>
      {seedList}
      <fieldset className="field" style={{ border: 0, padding: 0 }}>
        <legend className="small" style={{ fontWeight: 600 }}>Look for</legend>
        {RELATIONS_OF.map((r) => (
          <label key={r.value} className="check">
            <input type="checkbox" checked={relations.includes(r.value)} onChange={() => store.set({ relations: relations.includes(r.value) ? relations.filter((x) => x !== r.value) : [...relations, r.value] })} /> {r.label}
          </label>
        ))}
      </fieldset>
      <WhyNot when={!busy && (seeds.length === 0 || relations.length === 0)} id="why-online-152">{seeds.length === 0 ? 'Choose the papers to search around first.' : 'Tick at least one kind of link: cited, citing or related.'}</WhyNot>
      <button type="button" className="btn btn-primary" style={{ width: '100%' }} aria-describedby={(!busy && (seeds.length === 0 || relations.length === 0)) ? 'why-online-152' : undefined} disabled={busy || seeds.length === 0 || relations.length === 0} onClick={() => ask({ kind: 'around', workIds: seeds.slice(0, 25), relations })}>
        <Search size={14} aria-hidden /> Search around {seeds.length ? plural(Math.min(seeds.length, 25), 'paper') : 'papers'}
      </button>
      <p className="muted small">Only the DOI, arXiv or OpenAlex identifier of these papers is sent, no title and nothing you wrote.{seeds.length > 25 && ' The first 25 are asked about.'}</p>
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      {unnamed.length > 0 && (
        <div className="callout small" role="note" aria-label="Papers without an identifier">
          <p style={{ marginTop: 0 }}>{unnamed.length === 1 ? `“${unnamed[0]!.title.slice(0, 80)}” has` : `${unnamed.length} of these papers have`} no identifier yet. You can go on:</p>
          <div className="stack" style={{ gap: 6 }}>
            <button type="button" className="btn btn-sm" onClick={() => setLookUp(unnamed.map((u) => u.id))}>Look {unnamed.length === 1 ? 'it' : 'them'} up by title…</button>
            <button type="button" className="btn btn-sm" onClick={() => byWords(unnamed[0]!)}>Search by words</button>
            <button type="button" className="btn btn-sm" onClick={onLocal}>Show links in my library</button>
          </div>
        </div>
      )}
      {lookUp && <CheckDetailsDialog workIds={lookUp} lookUp onClose={() => setLookUp(null)} />}
      {asking}
    </>
  );
}

function Words({ core, store }: { core: RemoteCore; store: SearchStore }) {
  const { text, unfilled } = useSearches(store);
  const { ask, asking, problem, busy } = useAsk(core, store);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) ask({ kind: 'words', words: text }); }}>
      <div className="field">
        <label htmlFor="disc-words">Words to search for</label>
        <input id="disc-words" className="input" value={text} maxLength={300} placeholder="cache admission learning" onChange={(e) => store.set({ text: e.target.value })} />
        {unfilled && <p className="callout small" role="note">The title of “{unfilled.slice(0, 80)}” is not filled in, because nobody has confirmed that this paper is public. Type only words that others may know.</p>}
        <span className="field-hint">Titles, authors or a topic. The words go to the services as they stand.</span>
      </div>
      <WhyNot when={!busy && !text.trim()} id="why-online-184">{'Type what to search for first.'}</WhyNot>
      <button type="submit" className="btn btn-primary" style={{ width: '100%' }} aria-describedby={(!busy && !text.trim()) ? 'why-online-184' : undefined} disabled={busy || !text.trim()}><Search size={14} aria-hidden /> Search by words</button>
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      {asking}
    </form>
  );
}

function Web({ core, store, onPlan }: { core: RemoteCore; store: SearchStore; onPlan: (p: ReferencePlanView) => void }) {
  const { web } = useSearches(store);
  const { settings } = useSnap();
  const nav = useNav();
  const [pasted, setPasted] = useState('');
  const [problem, setProblem] = useState('');
  const own = settings.webSearch.kind !== 'none';
  const words = web.words.trim();
  const read = () => {
    const ris = /^\s*TY {2}- /m.test(pasted);
    core.planReferences(ris ? 'pasted.ris' : 'pasted.bib', new TextEncoder().encode(pasted).buffer).then((p) => { setProblem(''); setPasted(''); onPlan(p); }, (e: unknown) => setProblem(e instanceof Error ? e.message : 'This could not be read.'));
  };
  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); if (own) void store.web(false); }}>
        <div className="field">
          <label htmlFor="web-words">Words to search for</label>
          <input id="web-words" className="input" value={web.words} maxLength={300} onChange={(e) => store.set({ web: { ...web, words: e.target.value } })} />
        </div>
        {own ? (
          <><WhyNot when={!web.busy && !words} id="why-online-211">{'Type what to search for first.'}</WhyNot>
          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} aria-describedby={(!web.busy && !words) ? 'why-online-211' : undefined} disabled={!words || web.busy}><Globe size={14} aria-hidden /> Search the internet here</button></>
        ) : (
          <p className="muted small">To see results here, set up a search service of your own in <button type="button" className="link-btn" onClick={() => nav.goArea('settings', { section: 'discovery' })}>Settings › Discovery services</button>.</p>
        )}
      </form>
      <div className="field" style={{ marginTop: 10 }}>
        <strong className="small">Open in your browser</strong>
        <div className="row-wrap">
          {IN_BROWSER.map((b) => words && b.url(words).length <= LONGEST_ADDRESS
            ? <a key={b.id} className="btn btn-sm" href={b.url(words)} rel="noreferrer">{b.name} <ExternalLink size={12} aria-hidden /></a>
            : <button key={b.id} type="button" className="btn btn-sm" disabled>{b.name}</button>)}
        </div>
        {words && IN_BROWSER.some((b) => b.url(words).length > LONGEST_ADDRESS) && <span className="small" role="status">These words are too long for the address of some services. Use fewer.</span>}
        <span className="field-hint">The words go to that service when you open it, under its own terms. Google offers no interface for programs to Scholar, so ResearchBase does not read its pages.</span>
      </div>
      <div className="field">
        <label htmlFor="web-paste">Paste references</label>
        <textarea id="web-paste" className="textarea mono" rows={4} value={pasted} spellCheck={false} placeholder="@article{…}" onChange={(e) => setPasted(e.target.value)} />
        <span className="field-hint">In Google Scholar choose Cite, then BibTeX, and copy the text to here. RIS works too.</span>
        <button type="button" className="btn btn-sm" disabled={!pasted.trim()} onClick={read}>Read and preview</button>
        {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      </div>
    </>
  );
}

const AGENT_NOTE = 'An agent that searches the internet passes your words on to services that ResearchBase does not see, also where the agent itself runs on this computer.';

function Agent({ core, store, seeds, seedList }: { core: RemoteCore; store: SearchStore; seeds: Id[]; seedList: ReactNode }) {
  const { question } = useSearches(store);
  const snap = useSnap();
  const nav = useNav();
  const [tell, setTell] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [saying, setSaying] = useState(false);
  const waiting = snap.works.filter((w) => seeds.includes(w.work.id) && awaitsStatus(w.work)).map((w) => w.work);
  const set = snap.settings;
  const agent = set.lookupAgent ?? set.aiProvider;
  const off = !set.aiEnabled || set.aiMode === 'disabled';
  const services = Object.entries(set.discoveryProviders).filter(([k, on]) => on && k in NAMES).map(([k]) => NAMES[k as keyof typeof NAMES]);
  const note = `${AGENT_NOTE} ${services.length ? `The titles, authors and identifiers it names are then looked up at ${named(services)}; until then none of them counts as a paper.` : 'Every scholarly service is switched off, so nothing it names can be looked up.'}`;
  const prepare = useMemo(() => (r: { question: string; papers: Id[] }) => core.prepareLookupAi(r.question, r.papers), [core]);
  const { send, shown } = useSender(core, prepare, { always: true, note, what: 'What goes with the question', waiting: 'Each paper it names is looked up afterwards.' });
  const toSettings = (section: string) => () => nav.goArea('settings', { section });
  const ask = async () => {
    setBusy(true);
    setProblem('');
    const r = await send({ question, papers: tell ? seeds.slice(0, 25) : [] });
    setBusy(false);
    if (!r.ok) setProblem(r.reason);
    else if (r.searchId) void store.confirm(r.searchId);
  };
  if (off) return <p className="callout small">AI is turned off, so no agent can be asked. You can allow it in <button type="button" className="link-btn" onClick={toSettings('ai')}>Settings › AI and privacy</button>.</p>;
  if (agent.kind === 'none' || !agent.model) return <p className="callout small">No agent is set up. Choose one in <button type="button" className="link-btn" onClick={toSettings('discovery')}>Settings › Discovery services</button>.</p>;
  return (
    <>
      <div className="field">
        <label htmlFor="agent-q">What are you looking for?</label>
        <textarea id="agent-q" className="textarea" rows={5} maxLength={2_000} value={question} onChange={(e) => store.set({ question: e.target.value })} />
        <span className="field-hint">
          {agent.model} answers. {agent.searches === true ? 'When it was tested it found a paper too new to have learnt.' : agent.searches === false ? 'When it was tested it could not look up a new paper: it answers from memory, and may name papers that do not exist.' : 'Whether it can look things up was not tested; you can do so in Settings.'}
        </span>
      </div>
      {seedList}
      {seeds.length > 0 && <label className="check small"><input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} /> Tell it these papers, by title, year and identifier</label>}
      <WhyNot when={!busy && !question.trim()} id="why-online-277">{'Type a question first.'}</WhyNot>
      <button type="button" className="btn btn-primary" style={{ width: '100%' }} aria-describedby={(!busy && !question.trim()) ? 'why-online-277' : undefined} disabled={busy || !question.trim()} onClick={() => void ask()}><Search size={14} aria-hidden /> {busy ? 'Asking…' : 'Ask the agent'}</button>
      <p className="muted small">You see the whole request before it goes. A paper it names can be imported only when a scholarly service has it.</p>
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      {problem && tell && waiting.length > 0 && <p className="small">Nobody has confirmed that {waiting.length === 1 ? `“${waiting[0]!.title}” is` : `${waiting.length} of these papers are`} public. <button type="button" className="link-btn" onClick={() => setSaying(true)}>Set the status…</button></p>}
      {saying && <StatusDialog works={waiting} onClose={() => { setSaying(false); setProblem(''); }} />}
      {shown}
    </>
  );
}
const NAMES = { openalex: 'OpenAlex', crossref: 'Crossref', arxiv: 'arXiv' } as const;

// ------------------------------------------------------------------ what came

type Sort = 'order' | 'fit' | 'year' | 'citations';

function Results({ core, store, way, one, seeds, onPlan, onPick }: { onPick: () => void; core: RemoteCore; store: SearchStore; way: Way; one: OneSearch; seeds: Id[]; onPlan: (p: ReferencePlanView) => void }) {
  const nav = useNav();
  const snap = useSnap();
  const [shownAs, setShownAs] = useState<'list' | 'graph' | 'area'>('list');
  const [sort, setSort] = useState<Sort>('order');
  const [fresh, setFresh] = useState(false);
  const [rows, setRows] = useState(ROWS);
  const [problem, setProblem] = useState('');
  const { view, busy, selected } = one;
  const aiOff = !snap.settings.aiEnabled || snap.settings.aiMode === 'disabled';
  useEffect(() => setRows(ROWS), [view?.searchId]);
  useEffect(() => { void store.see(way); }, [store, way]);
  useEffect(() => { if (way === 'agent' && aiOff) store.close('agent'); }, [store, way, aiOff]);
  const found = useMemo(() => {
    const all = (view?.found ?? []).filter((f) => !fresh || f.library.length === 0);
    return sort === 'order' ? all : [...all].sort((a, b) => (sort === 'fit' ? a.fit.place - b.fit.place : sort === 'year' ? (b.year ?? -1) - (a.year ?? -1) : (b.citations ?? -1) - (a.citations ?? -1)));
  }, [view, fresh, sort]);
  const byId = useMemo(() => new Map((view?.found ?? []).map((f) => [f.id, f])), [view]);
  const toggle = (id: Id) => store.select(way, selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  const external = useMemo(() => forGraph(found), [found]);
  const row = (f: FoundView, rank?: number) => <Row key={f.id} f={f} rank={rank} busy={busy} selected={selected.includes(f.id)} onToggle={() => toggle(f.id)} onExpand={(how) => void store.expand(way, f.id, how)} onOpen={(id) => nav.openPaper(id)} pdf={view && <OpenCopy core={core} searchId={view.searchId} f={f} works={snap.works} />} />;

  if (way === 'agent' && aiOff) return <Empty title="AI is turned off" icon={<Compass size={22} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('settings', { section: 'ai' })}>AI settings</button>}>What an agent named is not shown.</Empty>;
  if (!view) {
    return one.problem
      ? <Empty title="This search did not work" icon={<Compass size={22} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'discover' })}>How searching works</button>}><span role="alert">{one.problem}</span> Your library, your notes and the graph keep working.</Empty>
      : <Empty title={busy ? 'Searching…' : 'No search yet'} icon={<Compass size={22} />} actions={!busy && <button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'discover' })}>How searching works</button>}>{busy ? <span role="status">The first answers are on their way.</span> : 'What is found appears here. You see what would be sent before the first request.'}</Empty>;
  }
  // An order with a cut always names some of what it would hide: how close a paper is, and how it fits the reader.
  const inOrder = sort === 'fit' || (view.kind === 'around' && sort === 'order');
  const top = inOrder ? found.slice(0, view.cut) : found;
  const rest = inOrder ? found.slice(view.cut) : [];
  // Drawn from this list as it is shown, so that nothing above the cut is called hidden (review M41-01).
  const hidden = belowCut(inOrder ? found.map((f) => ({ id: f.id, citations: f.citations, draw: f.draw, apart: sort === 'fit' ? f.fit.score === 0 && !!f.citations : f.apart })) : [], { cut: view.cut, ...view.asked });
  const begun = one.sent?.identifiers.length ?? 0;
  const take = () => core.planDiscovered(view.searchId, selected).then((p) => { setProblem(''); onPlan(p); }, (e: unknown) => setProblem(e instanceof Error ? e.message : 'These could not be prepared.'));
  return (
    <>
      <div className="graph-toolbar" role="toolbar" aria-label="Results">
        <Segmented label="Results view" value={shownAs} onChange={setShownAs} options={[{ value: 'list', label: <><List size={13} aria-hidden /> List</> }, { value: 'graph', label: <><Network size={13} aria-hidden /> Graph</> }, ...(view.survey ? [{ value: 'area' as const, label: <><MapIcon size={13} aria-hidden /> Area</>, title: 'What the papers you began with cite together, and who and where recurs' }] : [])]} />
        <label className="row small">
          Sort
          <select className="select" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort results">
            <option value="order">{view.kind === 'around' ? 'How close they are' : view.kind === 'words' ? 'As the services gave them' : 'As they were named'}</option>
            <option value="fit">How well they fit you</option>
            <option value="year">Newest</option>
            <option value="citations">Most cited</option>
          </select>
        </label>
        <label className="check small"><input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} /> Only papers I do not have</label>
        <span className="spacer" />
        <span className="muted small" aria-live="polite">{plural(view.found.length, 'paper')}{selected.length ? `, ${selected.length} selected` : ''}</span>
        {busy && <button type="button" className="btn btn-sm" onClick={() => store.stop(way)}><Square size={12} aria-hidden /> Stop</button>}
        <WhyNot when={selected.length === 0} id="why-online-345">{'Tick the papers to import first.'}</WhyNot>
        <button type="button" className="btn btn-sm btn-primary" aria-describedby={(selected.length === 0) ? 'why-online-345' : undefined} disabled={selected.length === 0} onClick={() => void take()}><Download size={13} aria-hidden /> Preview and import</button>
      </div>
      {(one.problem || problem) && <p className="callout callout-warn small" role="alert" style={{ margin: 8 }}>{one.problem || problem}</p>}
      <div className="scroll-y" style={{ flex: 1 }}>
        <Asked core={core} view={view} one={one} store={store} way={way} />
        {view.named.length > 0 && <NamedList named={view.named} byId={byId} busy={busy} onGoOn={() => void store.goOn()} />}
        {view.full && <p className="callout small" style={{ margin: 8 }}>This search holds {plural(view.found.length, 'paper')}, the most it can. Choose fewer papers to start from, or other words.</p>}
        {shownAs === 'area' && view.survey ? (
          <Area
            onPick={onPick}
            survey={view.survey} seeds={begun}
            paper={(id, title) => (byId.has(id) ? <label className="check small"><input type="checkbox" checked={selected.includes(id)} onChange={() => toggle(id)} /> {title}</label> : title)}
            recent={{ busy: busy || view.full, ask: (what, of) => void store.recent(way, what, of) }}
          />
        ) : shownAs === 'graph' ? (
          <>
            <div style={{ height: 520, display: 'flex' }}>
              <CitationGraph workIds={seeds} edges={[]} external={external.slice(0, MOST_IN_GRAPH)} selected={selected} onSelect={(ids) => store.select(way, ids.filter((id) => byId.has(id)))} onOpen={(id) => (snap.works.some((w) => w.work.id === id) ? nav.openPaper(id) : toggle(id))} layout="network" label="Graph of what was found" />
            </div>
            {external.length > MOST_IN_GRAPH && <p className="small muted" style={{ padding: 8 }}>The first {MOST_IN_GRAPH} are drawn. All are in the list.</p>}
            <details><summary className="small" style={{ padding: '6px 10px' }}>Graph as a list</summary><GraphList workIds={seeds} edges={[]} external={external} selected={selected} onSelect={(ids) => store.select(way, ids.filter((id) => byId.has(id)))} onOpen={(id) => (snap.works.some((w) => w.work.id === id) ? nav.openPaper(id) : toggle(id))} /></details>
          </>
        ) : (
          <>
            <section aria-label="Results in order">
              {top.slice(0, rows).map((f, i) => row(f, i + 1))}
              {found.length === 0 && !busy && view.kind !== 'agent' && <p className="muted" style={{ padding: 12 }}>{view.found.length ? 'You have all of them.' : 'Nothing was found.'}</p>}
            </section>
            {rest.length > 0 && <Guards far={hidden.far} below={hidden.below} asked={view.asked} farNote={sort === 'fit' ? 'Often cited, and with nothing in common with what you read.' : 'Often cited, and about something else than the papers you began with.'} row={(id) => row(byId.get(id)!)} />}
            {rest.length > 0 && <section aria-label="Further down"><h3 className="small" style={{ padding: '10px 10px 0' }}>Further down ({rest.length})</h3>{rest.slice(0, rows).map((f, i) => row(f, view.cut + i + 1))}</section>}
            {Math.max(top.length, rest.length) > rows && <p style={{ padding: 10 }}><button type="button" className="btn btn-sm" onClick={() => setRows(rows + ROWS)}>Show more</button></p>}
          </>
        )}
      </div>
    </>
  );
}
const MOST_IN_GRAPH = 150;

const GAVE_NOTHING = { unknown: 'Not found', failed: 'Could not be looked up', kept: 'Not sent' } as const;
/** What was asked, what each service has, and what can be asked further. */
function Asked({ core, view, one, store, way }: { core: RemoteCore; view: NonNullable<OneSearch['view']>; one: OneSearch; store: SearchStore; way: Way }) {
  const nav = useNav();
  const [budget, setBudget] = useState<DiscoveryBudget | null>(null);
  const [sent, setSent] = useState<NetworkLogLine[] | null>(null);
  const asksOpenAlex = view.streams.some((x) => x.service === 'OpenAlex');
  // What OpenAlex said of its budget, once the search stops (Run 4 W3).
  useEffect(() => { if (asksOpenAlex && !one.busy) void core.discoveryBudget().then(setBudget, () => setBudget(null)); }, [core, asksOpenAlex, one.busy]);
  if (!one.sent && !view.unknown.length && !view.streams.length) return null;
  const fromS2 = view.found.some((f) => f.from.includes('Semantic Scholar'));
  return (
    <section className="callout small" aria-label="What was asked" style={{ margin: 8, display: 'block' }}>
      {one.sent && <div>Sent to {named(one.sent.to.map((t) => t.name))}: <span className="mono" style={{ overflowWrap: 'anywhere' }}>{one.sent.words ?? one.sent.identifiers.map((i) => i.value).join(', ')}</span>.{one.sent.withheld.length > 0 && ` Not sent: ${one.sent.withheld.map((w) => `“${w.title}” (${w.why})`).join(', ')}.`}</div>}
      {(['unknown', 'failed', 'kept'] as const).map((how) => { const of = view.unknown.filter((u) => u.how === how); return of.length > 0 && <div key={how}>{GAVE_NOTHING[how]}: {of.map((u) => `“${u.title}” (${u.why})`).join(', ')}</div>; })}
      {view.streams.length > 0 && (
        <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
          {view.streams.map((x) => (
            <li key={x.key}>
              {x.label}{x.label === x.service ? '' : ` (${x.service})`}: {x.total === null ? (x.seen ? `${x.seen} so far` : x.problem ? 'no answer' : one.busy && x.more ? 'asking…' : 'not asked yet') : `${x.seen.toLocaleString('en')} of ${x.total.toLocaleString('en')}${!x.more && x.seen < x.total ? ', the service gave no more' : ''}`}{x.parts ? `; ${x.parts.toLocaleString('en')} left out as figures, tables or supplements` : ''}
              {x.problem && <span role="status"> · {x.problem}</span>}
              {x.problem && x.keyHelps && <> <button type="button" className="link-btn" onClick={() => nav.goArea('settings', { section: 'discovery' })}>Use a key</button></>}
              {x.more && !view.full && !(one.busy && !x.seen && !x.problem) && <> <button type="button" className="link-btn" disabled={one.busy} aria-label={`${x.problem || !x.seen ? 'Ask again' : 'More'}: ${x.label}`} onClick={() => void store.more(way, x.key)}>{x.problem || !x.seen ? 'Ask again' : 'More'}</button></>}
            </li>
          ))}
        </ul>
      )}
      {budget && <div data-testid="discover-budget">OpenAlex’s budget: {budget.said}</div>}
      {fromS2 && <div className="muted">Some of these papers are data from Semantic Scholar (semanticscholar.org).</div>}
      <details onToggle={(e) => { if ((e.currentTarget as HTMLDetailsElement).open) void core.networkLog().then((l) => setSent(l.filter((x) => x.route === 'discovery')), () => setSent([])); }}>
        <summary>What was sent</summary>
        {sent && (sent.length ? (
          <table className="small" aria-label="Requests of Discover">
            <thead><tr><th scope="col">When</th><th scope="col">To</th><th scope="col">Answer</th></tr></thead>
            <tbody>{sent.slice(0, 40).map((l, i) => <tr key={i}><td>{new Date(l.at).toLocaleTimeString()}</td><td className="mono">{l.host}</td><td>{l.status ?? l.outcome}{l.pauseS ? `, asked for a pause of ${l.pauseS} s` : ''}</td></tr>)}</tbody>
          </table>
        ) : <p className="muted">Nothing was sent yet.</p>)}
        <p className="muted">Only the service, the time and its answer are recorded, never what was asked. All requests: Settings › Diagnostics.</p>
      </details>
    </section>
  );
}

const STATE: Record<NamedView['state'], { label: string; tone: 'muted' | 'ok' | 'warn' }> = {
  waiting: { label: 'Not looked up yet', tone: 'muted' }, found: { label: 'Found', tone: 'ok' }, 'not-found': { label: 'Not found', tone: 'warn' }, 'not-asked': { label: 'Could not be looked up', tone: 'warn' }, held: { label: 'Held back', tone: 'muted' },
};
/** What the agent named, beside what a service has of it. What it wrote is a hint (REQ-GRF-15). */
function NamedList({ named: all, byId, busy, onGoOn }: { named: NamedView[]; byId: ReadonlyMap<Id, FoundView>; busy: boolean; onGoOn: () => void }) {
  const found = all.filter((n) => n.state === 'found').length;
  return (
    <section aria-label="What the agent named" style={{ padding: '0 10px' }}>
      <h3 className="small">The agent named {plural(all.length, 'paper')}; {found} {found === 1 ? 'was' : 'were'} found at a scholarly service</h3>
      <p className="small muted">The words of the agent are not checked. Only the papers that were found are listed below and can be imported.</p>
      <ul className="stack" style={{ listStyle: 'none', padding: 0, gap: 6 }}>
        {all.map((n, i) => {
          const f = n.foundId ? byId.get(n.foundId) : undefined;
          return (
            <li key={i}>
              <Pill tone={STATE[n.state].tone}>{STATE[n.state].label}</Pill> {n.title} <span className="muted small">{[n.authors, n.year, n.identifier].filter(Boolean).join(' · ')}</span>
              {n.why && <div className="small muted">The agent: {n.why}</div>}
              {n.note && <div className="small">{n.note}</div>}
              {f && f.title !== n.title && <div className="small">Listed as “{f.title}”{f.year ? `, ${f.year}` : ''}.</div>}
            </li>
          );
        })}
      </ul>
      {!busy && all.some((n) => n.state === 'waiting') && <button type="button" className="btn btn-sm" onClick={onGoOn}>Look up the rest</button>}
    </section>
  );
}

const FIELD = { title: 'Title', year: 'Year', venue: 'Where it appeared' } as const;
function Row({ f, rank, busy, selected, onToggle, onExpand, onOpen, pdf }: { pdf: ReactNode; f: FoundView; rank?: number | undefined; busy: boolean; selected: boolean; onToggle: () => void; onExpand: (how: 'reference' | 'citing') => void; onOpen: (id: Id) => void }) {
  const at = doiUrl(f);
  const copy = f.copy && /^https:\/\//i.test(f.copy.url) ? f.copy : null;
  return (
    <div className={`result-item ${selected ? 'is-selected' : ''}`} data-result-id={f.id}>
      {rank !== undefined && <span className="result-rank">{rank}</span>}
      <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`Select ${f.title}`} style={{ marginTop: 3 }} />
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="result-title">{f.title}</div>
        <div className="result-meta">{[f.authors.length ? authorsShort(f.authors) : 'No authors given', f.year ?? 'year unknown', f.venue, f.citations === null ? 'citations unknown' : `cited ${f.citations.toLocaleString('en')} ${f.citations === 1 ? 'time' : 'times'}`].filter(Boolean).join(' · ')}</div>
        {f.reasons.length > 0 && <div className="result-why">{whySentence(f.reasons)}.</div>}
        {f.fit.score > 0 && <div className="result-why">For you: {f.fit.reasons.join('; ')} (fit {f.fit.score.toFixed(2)}).</div>}
        {f.differs.length > 0 && <div className="small muted">{f.differs.map((d) => `${FIELD[d.field]} at ${d.service}: ${d.value}`).join('. ')}.</div>}
        <div className="row-wrap" style={{ marginTop: 4 }}>
          {f.retracted && <Pill tone="danger">Retracted</Pill>}
          {f.library.map((l) => <Pill key={l.workId} tone="accent">{l.reason === 'doi' || l.reason === 'arxiv' ? 'In your library' : 'May be in your library'}</Pill>)}
          <Pill tone={f.open === 'open' ? 'ok' : 'muted'}>{f.open === 'open' ? 'Open access' : f.open === 'closed' ? 'No free copy known' : 'Access unknown'}</Pill>
          {f.score !== null && <span className="small muted" title="From 0 to 1 by fixed rules: links to the papers you began with, references in common, authors in common, citations, and whether it is recent.">Closeness {f.score.toFixed(2)}</span>}
          <span className="small muted">from {named(f.from)}</span>
        </div>
        <div className="row-wrap small" style={{ marginTop: 4 }}>
          {f.library[0] && <button type="button" className="link-btn" onClick={() => onOpen(f.library[0]!.workId)}>Open yours</button>}
          {f.canOpen && <button type="button" className="link-btn" disabled={busy} aria-label={`What “${f.title}” cites`} onClick={() => onExpand('reference')}>What it cites</button>}
          {f.canOpen && <button type="button" className="link-btn" disabled={busy} aria-label={`What cites “${f.title}”`} onClick={() => onExpand('citing')}>What cites it</button>}
          {at && <a href={at} rel="noreferrer" aria-label={`Open the page of “${f.title}” in your browser`}>Its page <ExternalLink size={11} aria-hidden /></a>}
          {copy && <a href={copy.url} rel="noreferrer" aria-label={`Open a free copy of “${f.title}” in your browser`}>Free copy{copy.licence ? ` (${copy.licence})` : ''} <ExternalLink size={11} aria-hidden /></a>}
          {pdf}
        </div>
      </div>
    </div>
  );
}

/** What was found as the graph draws it: each link a service's statement, none of them verified here. */
function forGraph(found: readonly FoundView[]): ExternalWork[] {
  return found.map((f) => ({
    id: f.id, title: f.title, authors: f.authors, year: f.year, venue: f.venue, citationCount: f.citations, openAccess: f.open, reason: f.reasons.length ? whySentence(f.reasons) : 'Found by this search',
    relation: 'reference', connectsTo: [], links: f.to.map(({ workId, how }) => ({ to: workId, how })), source: f.from[0] ?? 'Provider', duplicateOf: f.library.find((l) => l.reason === 'doi' || l.reason === 'arxiv')?.workId ?? null, score: f.score ?? 0, topics: f.topics,
  }));
}

function WebPages({ store, onIdentifier }: { store: SearchStore; onIdentifier: (id: string) => void }) {
  const nav = useNav();
  const { web } = useSearches(store);
  const stop = web.busy && <button type="button" className="btn btn-sm" onClick={() => store.stopWeb()}><Square size={12} aria-hidden /> Stop</button>;
  if (!web.asked || (!web.pages.length && !web.busy && !web.problem && web.page === 0)) return <Empty title="Nothing searched here yet" icon={<Globe size={22} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'discover' })}>How searching works</button>}>Open a search in your browser, or search with a service of your own. Pages are links, not papers: one with a DOI or arXiv identifier can be looked up and added.</Empty>;
  return (
    <div className="scroll-y" style={{ flex: 1 }}>
      <p className="small muted row" style={{ padding: '8px 10px' }} role="status"><span className="grow">{web.busy ? `Searching for “${web.asked}”…` : `“${web.asked}”${web.service ? ` at ${web.service}` : ''}: ${plural(web.pages.length, 'page')}. Nothing of this is kept.`}</span>{stop}</p>
      {web.problem && <p className="callout callout-warn small" role="alert" style={{ margin: 8 }}>{web.problem}</p>}
      <ul aria-label="Pages found" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {web.pages.map((p) => (
          <li key={p.url} className="result-item">
            <div className="grow" style={{ minWidth: 0 }}>
              {/^https:\/\//i.test(p.url) ? <a className="result-title" href={p.url} rel="noreferrer">{p.title}</a> : <span className="result-title">{p.title}</span>}
              <div className="result-meta">{p.host}{!/^https:\/\//i.test(p.url) && ' · not a secure address, so it is not opened from here'}</div>
              <div className="small">{p.words}</div>
              {p.identifier && <button type="button" className="btn btn-sm" style={{ marginTop: 4 }} onClick={() => onIdentifier(p.identifier!.value)}>Look up {p.identifier.value}</button>}
            </div>
          </li>
        ))}
      </ul>
      {web.more && !web.busy && <p style={{ padding: 10 }}><button type="button" className="btn btn-sm" onClick={() => void store.web(true)}>More pages</button></p>}
    </div>
  );
}
