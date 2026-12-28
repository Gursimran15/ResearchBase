import { useMemo, useState, type ReactNode } from 'react';
import { WhyNot } from '../components/WhyNot';
import { BookOpenCheck, ListChecks } from 'lucide-react';
import { namesOf } from '@researchbase/domain/biblio/fields';
import { folderAndBelow } from '@researchbase/domain/library/folders';
import type { CoreClient, CoreSnapshot, WorkView } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Empty, Pill } from '../components/bits';
import { authorsShort, plural, STATUS_LABEL, yearLabel } from '../format';
import { Guards } from './Guard';
import { decided, isFresh, triageOf, useTriage } from './triageStore';
import { useAsked } from './useAsked';
import '../graph/graph.css';

const ROWS = 50;
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Many papers at a time (READ-TRI-01 to 03): an order by rules on this computer, and the first pass on the first of them. */
export function Triage() {
  const core = useCore();
  const snap = useSnap();
  const nav = useNav();
  const store = triageOf(core);
  const { of, chosen, fresh } = useTriage(store);
  const [rows, setRows] = useState(ROWS);
  const [ticked, tick] = useState<Id[]>([]);

  const own = useMemo(() => snap.works.filter((w) => !w.group && !w.locked), [snap.works]);
  const [kind, id] = of.split(':') as [string, string | undefined];
  const project = snap.projects.find((p) => p.id === id);
  const folder = snap.collections.find((c) => c.id === id);
  // What was chosen may be gone since: then it is the whole library again, and the list says so.
  const here = (kind === 'project' && !project) || (kind === 'folder' && !folder) || (kind === 'chosen' && !chosen.length) ? 'all' : kind;
  const papers = useMemo(() => {
    if (here === 'project') return own.filter((w) => w.projectIds.includes(id!));
    if (here === 'folder') { const under = folderAndBelow(snap.collections, id!); return own.filter((w) => w.collectionIds.some((c) => under.has(c))); }
    if (here === 'chosen') { const set = new Set(chosen); return own.filter((w) => set.has(w.work.id)); }
    return own;
  }, [own, here, id, chosen, snap.collections]);
  const asked = useMemo(() => (fresh ? papers.filter(isFresh) : papers), [papers, fresh]);
  const answer = useAsked(useMemo(() => asked.map((w) => w.work.id), [asked]), (ids) => core.triage(ids));
  const byId = useMemo(() => new Map(asked.map((w) => [w.work.id, w])), [asked]);
  const folders = (p: Id, parent: Id | null, depth: number): ReactNode[] =>
    snap.collections.filter((c) => c.projectId === p && (c.parentId ?? null) === parent).flatMap((c) => [<option key={c.id} value={`folder:${c.id}`}>{`${'\u00a0\u00a0'.repeat(depth)}${c.name}`}</option>, ...folders(p, c.id, depth + 1)]);

  const v = answer.value;
  const ranked = (v?.ranked ?? []).filter((r) => byId.has(r.workId));
  const fit = new Map(ranked.map((r) => [r.workId, r]));
  const top = ranked.slice(0, v?.cut ?? 0);
  const rest = ranked.slice(v?.cut ?? 0);
  const picked = ticked.filter((x) => fit.has(x));
  const round = picked.length ? ranked.map((r) => r.workId).filter((x) => picked.includes(x)) : top.map((r) => r.workId).filter((x) => !decided(byId.get(x)!));
  const [problem, setProblem] = useState('');
  const start = async () => {
    setProblem('');
    try {
      await core.setMode(round[0]!, 'pass1');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The round could not be started.');
      return;
    }
    store.set({ queue: round });
    tick([]);
    nav.openPaper(round[0]!);
  };
  const row = (workId: Id, rank?: number) => {
    const w = byId.get(workId);
    const r = fit.get(workId);
    return w && r && <Paper key={workId} w={w} rank={rank} score={r.score} reasons={r.reasons} ticked={picked.includes(workId)} onTick={() => tick(picked.includes(workId) ? picked.filter((x) => x !== workId) : [...picked, workId])} onOpen={() => nav.openPaper(workId)} />;
  };
  const nothing = v && v.against.read + v.against.projects + v.against.problems === 0;
  return (
    <div className="graph-main">
      <div className="graph-toolbar" role="toolbar" aria-label="Triage">
        <label className="row small">
          Papers of
          <select className="select" style={{ width: 'auto' }} value={here === 'all' ? 'all' : of} onChange={(e) => { store.set({ of: e.target.value }); setRows(ROWS); tick([]); }}>
            <option value="all">Whole library</option>
            {chosen.length > 0 && <option value="chosen">Your selection ({chosen.length})</option>}
            {snap.projects.map((p) => <optgroup key={p.id} label={p.name}><option value={`project:${p.id}`}>All of {p.name}</option>{folders(p.id, null, 1)}</optgroup>)}
          </select>
        </label>
        <label className="check small"><input type="checkbox" checked={fresh} onChange={(e) => store.set({ fresh: e.target.checked })} /> Only papers I have not read or decided on</label>
        <span className="spacer" />
        <span className="muted small" aria-live="polite">{answer.state === 'answered' && plural(ranked.length, 'paper')}</span>
        <WhyNot when={round.length === 0} id="why-triage-87">{'No paper is waiting for a first pass.'}</WhyNot>
        <button type="button" className="btn btn-sm btn-primary" aria-describedby={(round.length === 0) ? 'why-triage-87' : undefined} disabled={round.length === 0} onClick={() => void start()}>
          <BookOpenCheck size={13} aria-hidden /> {picked.length ? `First pass on the ${picked.length} selected` : `First pass on the top ${round.length || (v?.cut ?? '')}`}
        </button>
      </div>
      <div className="scroll-y" style={{ flex: 1 }}>
        {problem && <p className="callout callout-warn small" role="alert" style={{ margin: 8 }}>{problem}</p>}
        {answer.state === 'failed' ? <p className="callout callout-warn small" role="alert" style={{ margin: 8 }}>The papers could not be ordered: {answer.why}</p>
          : answer.state === 'asking' ? <p className="muted small" role="status" style={{ padding: 12 }}>Comparing with what you have read…</p>
            : ranked.length === 0 ? <Empty title="Nothing to triage" icon={<ListChecks size={22} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('library')}>Open the Library</button>}>{papers.length ? 'You have read or decided on all of these papers.' : 'There are no papers here yet.'}</Empty> : (
              <>
                <p className={`callout small ${nothing ? 'callout-warn' : ''}`} style={{ margin: 8 }}>
                  {nothing ? 'You have not read anything yet, and have no project and no open problem. There is nothing to compare these papers with, so their order says nothing.'
                    : `Compared on this computer with ${plural(v!.against.read, 'paper')} you read or kept something of, ${plural(v!.against.projects, 'project')} and ${plural(v!.against.problems, 'open problem')}. Nothing was sent. The fit goes from 0 to 1 by fixed rules: citations to and from these papers count most, then words in common, topics and names.`}
                </p>
                <section aria-label="Read first">{top.map((r, i) => row(r.workId, i + 1))}</section>
                <Guards far={v!.far} below={v!.below} asked={v!.asked} farNote="Often cited, and with nothing in common with what you read." row={(x) => row(x)} />
                {rest.length > 0 && <section aria-label="Further down"><h3 className="small" style={{ padding: '10px 10px 0' }}>Further down ({rest.length})</h3>{rest.slice(0, rows).map((r, i) => row(r.workId, v!.cut + i + 1))}</section>}
                {rest.length > rows && <p style={{ padding: 10 }}><button type="button" className="btn btn-sm" onClick={() => setRows(rows + ROWS)}>Show more</button></p>}
              </>
            )}
      </div>
    </div>
  );
}

function Paper({ w, rank, score, reasons, ticked, onTick, onOpen }: { w: WorkView; rank?: number | undefined; score: number; reasons: string[]; ticked: boolean; onTick: () => void; onOpen: () => void }) {
  const title = w.work.title || 'Untitled paper';
  const status = w.reader?.status ?? 'unread';
  return (
    <div className={`result-item ${ticked ? 'is-selected' : ''}`} data-result-id={w.work.id}>
      {rank !== undefined && <span className="result-rank">{rank}</span>}
      <input type="checkbox" checked={ticked} onChange={onTick} aria-label={`Select ${title}`} style={{ marginTop: 3 }} />
      <div className="grow" style={{ minWidth: 0 }}>
        <button type="button" className="link-btn result-title" onClick={onOpen}>{title}</button>
        <div className="result-meta">{[namesOf(w.work).length ? authorsShort(namesOf(w.work)) : 'No authors given', yearLabel(w.work.year), w.work.venue].filter(Boolean).join(' · ')}</div>
        <div className="result-why">{sentence(reasons.join('; '))}.</div>
        <div className="row-wrap" style={{ marginTop: 4 }}>
          <span className="small muted">Fit {score.toFixed(2)}</span>
          {status !== 'unread' && <Pill tone="muted">{STATUS_LABEL[status].label}</Pill>}
          {decided(w) && <Pill tone="ok">First pass done</Pill>}
        </div>
      </div>
    </div>
  );
}

/** Below the decision of a first pass: how far this round is, and the next paper of it (READ-TRI-02). */
export function NextInTriage({ core, snap, workId }: { core: CoreClient; snap: CoreSnapshot; workId: Id }) {
  const nav = useNav();
  const store = triageOf(core);
  const { queue } = useTriage(store);
  const [problem, setProblem] = useState('');
  const works = queue.flatMap((id) => snap.works.find((w) => w.work.id === id) ?? []);
  if (!queue.includes(workId)) return null;
  const open = works.filter((w) => !decided(w));
  const at = works.findIndex((w) => w.work.id === workId);
  const next = [...works.slice(at + 1), ...works.slice(0, at)].find((w) => !decided(w));
  return (
    <div className="callout small" role="group" aria-label="Your triage" style={{ display: 'block', marginTop: 8 }}>
      <div>Your triage: {works.length - open.length} of {works.length} decided.</div>
      {next && <button type="button" className="btn btn-sm" style={{ height: 'auto', minHeight: 24, maxWidth: '100%', margin: '6px 0', whiteSpace: 'normal', overflowWrap: 'anywhere', textAlign: 'left' }} onClick={() => void core.setMode(next.work.id, 'pass1').then(() => { setProblem(''); nav.openPaper(next.work.id); }, (e: unknown) => setProblem(e instanceof Error ? e.message : 'The next paper could not be opened.'))}>Next: {next.work.title || 'Untitled paper'}</button>}
      {problem && <div role="alert">{problem}</div>}
      {' '}<button type="button" className="btn btn-sm btn-ghost" onClick={() => { store.set({ queue: [] }); nav.goArea('discover', { scope: 'triage' }); }}>{open.length ? 'End this round' : 'Back to the list'}</button>
    </div>
  );
}
