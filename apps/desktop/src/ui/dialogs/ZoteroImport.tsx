import { useEffect, useMemo, useRef, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { FolderOpen, Info } from 'lucide-react';
import type { ZoteroTreeNode } from '@researchbase/domain/biblio/zotero';
import type { ZoteroAllowed, ZoteroApplyOptions, ZoteroApplyResult, ZoteroCheckView, ZoteroDecision, ZoteroLibraryView, ZoteroMeasureView, ZoteroPlanRow, ZoteroPlanView, ZoteroProgress, ZoteroReadProgressView } from '@researchbase/domain/biblio/zoteroView';
import { FILE_LABEL, type ZoteroFileState, type ZoteroReport, type ZoteroReportHead } from '@researchbase/domain/biblio/zoteroReport';
import { useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { DestinationPicker, destinationLabel, type Destination } from './common';
import { ZoteroReportView } from './ZoteroReport';
import { shortDate } from '../format';
import './dialogs.css';

/** The calls the dialog needs from the core; tests give their own. */
export interface ZoteroCalls {
  zoteroLibraries(): Promise<ZoteroLibraryView[]>;
  planZotero(input: { library: string; collectionKeys: string[] | null }): Promise<ZoteroPlanView>;
  compareZotero(planId: string, allowed: ZoteroAllowed): Promise<ZoteroPlanView>;
  applyZotero(planId: string, decisions: ZoteroDecision[], options: ZoteroApplyOptions): Promise<ZoteroApplyResult>;
  zoteroProgress(): Promise<ZoteroProgress | null>;
  stopZotero(): Promise<void>;
  zoteroReports(): Promise<ZoteroReportHead[]>;
  zoteroReport(id: string): Promise<ZoteroReport>;
  /** Run 4 W2: the connection check, a read's progress and its stop, and the measurement. Optional for older test fakes. */
  zoteroCheck?(): Promise<ZoteroCheckView>;
  zoteroReadProgress?(): Promise<ZoteroReadProgressView | null>;
  stopZoteroRead?(): Promise<void>;
  zoteroMeasure?(input: { library: string; collectionKeys: string[] | null }): Promise<ZoteroMeasureView>;
}

const CHECK_TONE: Record<ZoteroCheckView['state'], string> = { ok: 'callout-ok', slow: 'callout-warn', closed: 'callout-warn', absent: 'callout-warn', 'api-off': 'callout-warn', unauthorized: 'callout-warn', busy: 'callout-warn', 'not-zotero': 'callout-warn' };
const n = (x: number) => x.toLocaleString('en');
/** "Reading Zotero: 1,200 of 12,345 entries" (Run 4 W2.3). */
export function readLine(p: ZoteroReadProgressView): string {
  const what = p.phase === 'collections' ? 'Reading Zotero’s collections' : p.phase === 'children' ? `Reading notes, files and annotations: ${n(p.read)}${p.total !== null ? ` of ${n(p.total)}` : ''} papers and files` : `Reading Zotero: ${n(p.read)}${p.total !== null ? ` of ${n(p.total)}` : ''} entries`;
  const retry = p.retry ? ` Zotero is slow: trying ${p.asking} again (try ${p.retry.attempt}, waiting up to ${p.retry.seconds} s).` : '';
  return `${what}.${retry}`;
}

const REASON: Record<ZoteroPlanRow['matches'][number]['reason'], string> = { doi: 'same DOI', arxiv: 'same arXiv identifier', 'same-file': 'the PDF is the same file', 'title-author-year': 'same title, first author and year', title: 'same title' };
const FIELD: Record<string, string> = { entryType: 'type', title: 'title', authors: 'authors', year: 'year', venue: 'venue', volume: 'volume', number: 'issue or number', pages: 'pages', publisher: 'publisher', series: 'series', editors: 'editors', doi: 'DOI', arxiv: 'arXiv identifier', url: 'link', abstract: 'abstract', status: 'status' };
const LISTED = 200;
const REVIEW_ROWS = 300;

/**
 * Import from the Zotero desktop application on this computer (REQ-ZOT-01 to REQ-ZOT-09, D-55, D-107), in steps: choose
 * collections and what comes along; see and allow the folders whose files would be read; decide on possible duplicates;
 * import, in parts and with a way to stop; read what became of every entry. Zotero is only read.
 */
/** The most notes on an import drawn in the preview; the rest are counted. */
export const WARNINGS_SHOWN = 200;

export function ZoteroImport({ core, onClose }: { core: ZoteroCalls; onClose: () => void }) {
  const snap = useSnap();
  const [libs, setLibs] = useState<ZoteroLibraryView[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [libId, setLibId] = useState<string>('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [whole, setWhole] = useState(false);
  const [opts, setOpts] = useState({ tags: true, ownTags: true, notes: true, files: true, supplements: true, marks: true });
  const [dest, setDest] = useState<Destination>({ projectId: null, collectionId: null });
  const [plan, setPlan] = useState<ZoteroPlanView | null>(null);
  const [choices, setChoices] = useState<Record<string, ZoteroDecision>>({});
  const [busy, setBusy] = useState(false);
  /** The folders to read, and whether the person has gone past that step. */
  const [allowed, setAllowed] = useState<ZoteroAllowed>({ stored: true, linked: [] });
  const [asking, setAsking] = useState(false);
  const [progress, setProgress] = useState<ZoteroProgress | null>(null);
  const [report, setReport] = useState<ZoteroReport | null>(null);
  const [earlier, setEarlier] = useState<ZoteroReportHead[]>([]);
  const [check, setCheck] = useState<ZoteroCheckView | null>(null);
  const [reading, setReading] = useState<ZoteroReadProgressView | null>(null);
  // Closing the window during a read stops it: a window that is gone could neither show it nor stop it (review R4-1-14).
  const readingNow = useRef(false);
  readingNow.current = reading !== null;
  useEffect(() => () => { if (readingNow.current) void core.stopZoteroRead?.(); }, [core]);
  const [measure, setMeasure] = useState<ZoteroMeasureView | 'running' | null>(null);

  useEffect(() => {
    let live = true;
    setProblem(null);
    setLibs(null);
    core.zoteroLibraries().then(
      (l) => { if (live) { setLibs(l); setLibId((id) => id || l[0]?.id || ''); } },
      (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : 'Zotero could not be reached.'); },
    );
    core.zoteroReports().then((r) => { if (live) setEarlier(r); }, () => undefined);
    // Whether Zotero can be read, said before anything is chosen (Run 4 W2.1).
    setCheck(null);
    core.zoteroCheck?.().then((c) => { if (live) setCheck(c); }, () => undefined);
    // One that runs already, begun before this window was opened.
    core.zoteroProgress().then((p) => { if (live && p) setProgress(p); }, () => undefined);
    return () => { live = false; };
  }, [core, attempt]);

  const running = progress !== null;
  useEffect(() => {
    if (!running) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const p = await core.zoteroProgress().catch(() => null);
      if (!live) return;
      if (p) { setProgress(p); timer = setTimeout(() => void ask(), 400); return; }
      // It has ended. Where it was begun in this window, its own answer brings the report.
      if (begun.current) return;
      setProgress(null);
      const [last] = await core.zoteroReports().catch(() => []);
      if (live && last) setReport(await core.zoteroReport(last.id));
    };
    timer = setTimeout(() => void ask(), 400);
    return () => { live = false; clearTimeout(timer); };
  }, [core, running]);

  const lib = libs?.find((l) => l.id === libId) ?? null;
  const projectName = lib && (lib.kind === 'personal' ? 'Zotero' : lib.name);
  useEffect(() => {
    // Where it went the last time, or a project of its own: only a project keeps Zotero's folders.
    if (lib) setDest(lib.before ? { projectId: lib.before, collectionId: null } : lib.collections.length ? { projectId: null, collectionId: null, newProject: lib.kind === 'personal' ? 'Zotero' : lib.name } : { projectId: null, collectionId: null });
  }, [lib]);
  // Collections checked through an ancestor: shown checked and fixed.
  const inherited = useMemo(() => {
    const s = new Set<string>();
    const walk = (xs: ZoteroTreeNode[], on: boolean) => { for (const x of xs) { if (on) s.add(x.key); walk(x.children, on || selected.has(x.key)); } };
    if (lib) walk(lib.collections, false);
    return s;
  }, [lib, selected]);
  const titles = useMemo(() => new Map(snap.works.map((w) => [w.work.id, w.work.title])), [snap.works]);
  /** Papers whose details were guessed from their PDF or file name and not checked: a merge replaces them (D-52, M10-02). */
  const unchecked = useMemo(() => new Set(snap.works.filter((w) => w.work.metadataReview).map((w) => w.work.id)), [snap.works]);

  const tried = async (fn: () => Promise<void>, otherwise: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : otherwise);
    } finally {
      setBusy(false);
    }
  };
  /** While Zotero is read, its progress is asked for (Run 4 W2.3). */
  const watchRead = () => {
    let live = true;
    const ask = async () => {
      const p = await core.zoteroReadProgress?.().catch(() => null);
      if (!live) return;
      if (p) setReading(p);
      setTimeout(() => { if (live) void ask(); }, 400);
    };
    if (core.zoteroReadProgress) void ask();
    return () => { live = false; setReading(null); };
  };
  const planFor = (library: string, collectionKeys: string[] | null) => tried(async () => {
    const done = watchRead();
    let p: ZoteroPlanView;
    try { p = await core.planZotero({ library, collectionKeys }); } finally { done(); }
    setPlan(p);
    setChoices({});
    setAllowed({ stored: p.folders.stored !== null, linked: [] });
    setAsking(opts.files && (p.folders.stored !== null || p.folders.linked.length > 0));
  }, 'Zotero could not be read.');
  const preview = () => (lib ? planFor(lib.id, whole ? null : [...selected]) : Promise.resolve());
  const compare = () => tried(async () => {
    if (plan && (allowed.stored || allowed.linked.length)) setPlan(await core.compareZotero(plan.planId, allowed));
    setAsking(false);
  }, 'The files could not be compared.');
  const begun = useRef(false);
  const apply = () => tried(async () => {
    if (!plan) return;
    begun.current = true;
    setProgress({ done: 0, total: plan.rows.length, files: 0, title: '', stopping: false });
    try {
      const r = await core.applyZotero(plan.planId, Object.values(choices), { tags: opts.tags, ownTags: opts.ownTags, notes: opts.notes, marks: opts.marks, supplements: opts.supplements, files: opts.files ? allowed : null, destination: dest });
      setPlan(null);
      if (r.reportId) setReport(await core.zoteroReport(r.reportId));
      else onClose();
    } finally {
      begun.current = false;
      setProgress(null);
    }
  }, 'The import failed.');

  const review = plan?.rows.filter((r) => r.kind === 'candidate') ?? [];
  const updates = plan?.rows.filter((r) => r.kind === 'update') ?? [];
  const fresh = plan?.rows.filter((r) => r.kind === 'new') ?? [];
  const removed = plan?.rows.filter((r) => r.kind === 'removed-at-source') ?? [];
  const binned = plan?.rows.filter((r) => r.kind === 'in-trash') ?? [];
  const erased = plan?.rows.filter((r) => r.kind === 'erased') ?? [];
  const sure = review.filter((r) => r.suggest);
  const actionOf = (r: ZoteroPlanRow): string => {
    const c = choices[r.itemKey];
    if (c) return c.action === 'merge' ? `merge:${c.mergeInto}` : c.action;
    return r.kind === 'candidate' ? (r.bare && r.suggest ? `merge:${r.suggest}` : 'later') : 'import';
  };
  const total = plan ? fresh.length + updates.length + review.filter((r) => !['skip', 'later'].includes(actionOf(r))).length + removed.length + [...binned, ...erased].filter((r) => choices[r.itemKey]).length : 0;
  const canPreview = !!lib && (whole || selected.size > 0);

  const option = (key: keyof typeof opts, label: string, off = false) => (
    <label className={`row small ${off ? 'muted' : ''}`} style={{ gap: 6 }}><input type="checkbox" checked={opts[key] && !off} disabled={off} onChange={(e) => setOpts((o) => ({ ...o, [key]: e.target.checked }))} /> {label}</label>
  );
  const tree = (xs: ZoteroTreeNode[], depth: number) => (
    // Nested lists of checkboxes, navigated with Tab like any form: no tree role, which would promise arrow-key
    // navigation (review M10-10).
    <ul className="tree" aria-label={depth ? undefined : 'Zotero collections'} style={{ listStyle: 'none', margin: 0, paddingLeft: depth ? 18 : 0 }}>
      {xs.map((x) => {
        const via = inherited.has(x.key) || whole;
        return (
          <li key={x.key}>
            <label className="row small" style={{ gap: 6 }}>
              <input
                type="checkbox"
                checked={via || selected.has(x.key)}
                disabled={via}
                onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(x.key)) n.delete(x.key); else n.add(x.key); return n; })}
              />
              {x.name}{x.count !== undefined && <span className="muted">({x.count})</span>}
              {via && !whole && <span className="muted">(with its parent)</span>}
            </label>
            {x.children.length > 0 && tree(x.children, depth + 1)}
          </li>
        );
      })}
    </ul>
  );

  const tick = (r: ZoteroPlanRow, action: 'restore' | 'import', on: boolean) => setChoices((cs) => {
    const next = { ...cs };
    if (on) next[r.itemKey] = { itemKey: r.itemKey, action };
    else delete next[r.itemKey];
    return next;
  });

  if (report) {
    return (
      <Dialog title="What became of everything in Zotero" size="xl" onClose={onClose} footer={
        <>
          <span className="muted small grow">This report is kept. You find it again under Import from Zotero.</span>
          <button type="button" className="btn" disabled={busy} onClick={() => { setReport(null); setPlan(null); setAttempt((n) => n + 1); }}>Back to the start</button>
          <button type="button" className="btn" disabled={busy} onClick={() => { const { asked } = report; setReport(null); void planFor(asked.library, asked.collectionKeys); }}>Import the same again…</button>
          <button type="button" className="btn btn-primary" onClick={onClose}>Close</button>
        </>
      }>
        <ZoteroReportView report={report} onClose={onClose} />
      </Dialog>
    );
  }
  if (progress) {
    return (
      <Dialog title="Importing from Zotero" size="lg" onClose={onClose} footer={
        <>
          <span className="muted small grow">You can close this and go on working. The report is kept.</span>
          <button type="button" className="btn" disabled={progress.stopping} onClick={() => { setProgress({ ...progress, stopping: true }); void core.stopZotero(); }}>{progress.stopping ? 'Stopping…' : 'Stop'}</button>
          <button type="button" className="btn" onClick={onClose}>Close, and go on importing</button>
        </>
      }>
        <div className="stack">
          <p role="status">{progress.done.toLocaleString('en')} of {progress.total.toLocaleString('en')} entries{progress.files ? `, ${progress.files.toLocaleString('en')} file${progress.files === 1 ? '' : 's'} copied` : ''}</p>
          <div className="progress" role="progressbar" aria-label="Import from Zotero" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}><span style={{ width: `${(100 * progress.done) / Math.max(1, progress.total)}%` }} /></div>
          <p className="small muted" style={{ minHeight: 20 }}>{progress.title}</p>
          <p className="small muted">What is stopped goes on where it was when you import again. Nothing comes twice.</p>
        </div>
      </Dialog>
    );
  }
  const folders = plan ? [...(plan.folders.stored ? [{ ...plan.folders.stored, stored: true }] : []), ...plan.folders.linked.map((f) => ({ ...f, stored: false }))] : [];
  const notHere = plan ? (['not-here', 'moved', 'refused', 'link', 'web-page'] as ZoteroFileState[]).filter((k) => plan.files[k]) : [];
  return (
    <Dialog
      title="Import from Zotero"
      size="xl"
      onClose={onClose}
      footer={
        <>
          <span className="muted small grow">{plan && !asking ? `Destination: ${destinationLabel(snap, dest)} · ` : ''}Zotero is only read, never changed</span>
          {plan && <button type="button" className="btn" disabled={busy} onClick={() => { if (!asking && opts.files && folders.length) setAsking(true); else setPlan(null); }}>{!asking && opts.files && folders.length ? 'Back to the files' : 'Back to the collections'}</button>}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          {!plan ? (
            <><WhyNot when={!busy && !canPreview} id="why-zoteroimport-276">{!lib ? 'Choose a library first.' : 'Tick a collection or the whole library first.'}</WhyNot>
            <button type="button" className="btn btn-primary" aria-describedby={(!busy && !canPreview) ? 'why-zoteroimport-276' : undefined} disabled={busy || !canPreview} onClick={() => void preview()}>{busy ? 'Reading Zotero…' : 'Preview'}</button></>
          ) : asking ? (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void compare()}>{busy ? 'Comparing files…' : allowed.stored || allowed.linked.length ? 'Allow and go on' : 'Go on without files'}</button>
          ) : (
            // Already imported and unchanged items still get their folders, files and notes, for instance in a newly chosen project.
            <><WhyNot when={!busy && total === 0 && !plan.counts.unchanged && !plan.counts.standaloneNotes} id="why-zoteroimport-281">{'Nothing to import: this library has nothing new.'}</WhyNot>
            <button type="button" className="btn btn-primary" aria-describedby={(!busy && total === 0 && !plan.counts.unchanged && !plan.counts.standaloneNotes) ? 'why-zoteroimport-281' : undefined} disabled={busy || (total === 0 && !plan.counts.unchanged && !plan.counts.standaloneNotes)} onClick={() => void apply()}>
              {total ? `Import ${total}` : 'Bring what is missing'}
            </button></>
          )}
        </>
      }
    >
      <div className="stack">
        {/* A Zotero that the check found closed or absent says so once, with its own button (review R4-1-14). */}
        {problem && !(check && check.state !== 'ok' && !libs && !plan) && (
          <div className="callout callout-warn small" role="alert">
            <span className="grow">{problem}</span>
            {!libs && <button type="button" className="btn btn-sm" onClick={() => setAttempt((x) => x + 1)}>Try again</button>}
            {libs && !plan && lib && canPreview && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void preview()}>Try again</button>}
          </div>
        )}
        {check && !plan && (
          <div className={`callout small ${CHECK_TONE[check.state]}`} role="status" data-testid="zotero-check">
            <span className="grow">{check.message}</span>
            {check.state !== 'ok' && <button type="button" className="btn btn-sm" onClick={() => setAttempt((x) => x + 1)}>Check again</button>}
          </div>
        )}
        {reading && (
          <div className="stack" data-testid="zotero-reading">
            {/* The numbers change every few hundred milliseconds: they are not read out; the phase is, when it changes (review R4-1-14). */}
            <p className="small" aria-hidden="true">{readLine(reading)}</p>
            <p className="sr-only" role="status">{reading.phase === 'collections' ? 'Reading Zotero’s collections.' : reading.phase === 'children' ? 'Reading the notes and files of the papers.' : 'Reading Zotero’s entries.'}{reading.retry ? ' Zotero is slow; asking again.' : ''}</p>
            {reading.total !== null && reading.total > 0 && <div className="progress" role="progressbar" aria-label="Reading Zotero" aria-valuemin={0} aria-valuemax={reading.total} aria-valuenow={Math.min(reading.read, reading.total)}><span style={{ width: `${(100 * Math.min(reading.read, reading.total)) / reading.total}%` }} /></div>}
            <div className="row-wrap">
              <button type="button" className="btn btn-sm" disabled={reading.stopping} onClick={() => void core.stopZoteroRead?.()}>{reading.stopping ? 'Stopping…' : 'Stop'}</button>
              <span className="small muted">What is read is kept: Try again goes on from there.</span>
            </div>
          </div>
        )}
        {!libs && !problem && <p className="small muted" role="status">Connecting to Zotero on this computer…</p>}
        {libs && !plan && lib && (
          <>
            {libs.length > 1 && (
              <div className="field">
                <label htmlFor="zot-lib">Library</label>
                <select id="zot-lib" className="select" value={libId} onChange={(e) => { setLibId(e.target.value); setSelected(new Set()); setWhole(false); }}>
                  {libs.map((l) => <option key={l.id} value={l.id}>{l.name}{l.kind === 'group' ? ' (group library)' : ''}</option>)}
                </select>
              </div>
            )}
            <label className="row small" style={{ gap: 6 }}>
              <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />
              The whole library
            </label>
            {lib.collections.length ? <div className="table-wrap" style={{ maxHeight: 260, padding: 6 }}>{tree(lib.collections, 0)}</div> : <p className="small muted">This library has no collections; import the whole library.</p>}
            {lib.warnings.length > 0 && <ul className="small muted" aria-label="Notes on the library">{lib.warnings.map((w, k) => <li key={k}>{w}</li>)}</ul>}
            <fieldset className="stack" style={{ gap: 4, border: 0, padding: 0 }}>
              <legend className="small strong">Bring along</legend>
              <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked disabled /> Details and citation keys (always)</label>
              {option('files', 'PDFs (copied into ResearchBase; Zotero keeps its own)')}
              {option('supplements', 'Further files of a paper, such as appendices and data', !opts.files)}
              {option('marks', 'Highlights and notes made on the pages', !opts.files)}
              {option('notes', 'Notes (as plain text, private)')}
              {option('tags', 'Tags')}
              {option('ownTags', 'Also the tags that Zotero took from catalogues and web pages', !opts.tags)}
            </fieldset>
            <div className="field">
              <label htmlFor="zot-dest">Add to</label>
              <DestinationPicker id="zot-dest" snap={snap} value={dest} onChange={setDest} newProject={projectName ?? undefined} />
              <span className="small muted">{dest.projectId || dest.newProject ? 'Zotero’s folders and their subfolders are kept in this project. Every paper is in your library as well.' : 'Without a project, the papers go to your library without Zotero’s folders.'}</span>
            </div>
            <div className="callout small">
              <Info size={14} aria-hidden />
              <span>Importing the same collections again brings in what is new or changed in Zotero and duplicates nothing. Details you corrected here are kept.</span>
            </div>
          </>
        )}
        {libs && !plan && lib && core.zoteroMeasure && (
          <details>
            <summary className="small">Zotero slow? Measure each request</summary>
            <div className="stack" style={{ marginTop: 4 }}>
              <p className="small muted">Reads what you chose, as a preview would, and times each request. Nothing is imported. Only counts, times and the requests asked are shown (Zotero’s keys of the collections and entries, never a title), and nothing is sent anywhere; you may copy them for a report.</p>
              <div className="row-wrap">
                <button type="button" className="btn btn-sm" disabled={busy || measure === 'running' || !canPreview} onClick={() => { setMeasure('running'); const done = watchRead(); void core.zoteroMeasure!({ library: lib.id, collectionKeys: whole ? null : [...selected] }).then((m) => setMeasure(m), (e: unknown) => { setMeasure(null); setProblem(e instanceof Error ? e.message : 'Zotero could not be measured.'); }).finally(done); }}>{measure === 'running' ? 'Measuring…' : 'Measure'}</button>
                {measure && measure !== 'running' && <button type="button" className="btn btn-sm" onClick={() => void navigator.clipboard?.writeText(measureText(measure))}>Copy the measurement</button>}
              </div>
              {measure && measure !== 'running' && (
                <>
                  <p className="small" role="status" data-testid="zotero-measure">{n(measure.entries)} entries in {(measure.ms / 1000).toFixed(1)} s, {n(measure.timings.length)} requests; the slowest took {(measure.slowest / 1000).toFixed(1)} s.{measure.failed ? ` It ended with: ${measure.failed}` : ''}</p>
                  <div className="table-wrap" style={{ maxHeight: 200 }}>
                    <table className="table" aria-label="Requests to Zotero">
                      <thead><tr><th>Request</th><th>Answer</th><th>Entries</th><th>Time</th></tr></thead>
                      <tbody>{[...measure.timings].sort((a, b) => b.ms - a.ms).slice(0, 200).map((t, i) => <tr key={i}><td className="small">{t.what}</td><td className="small">{t.status}</td><td className="small">{t.entries}</td><td className="small">{(t.ms / 1000).toFixed(2)} s</td></tr>)}</tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </details>
        )}
        {libs && !plan && earlier.length > 0 && (
          <details>
            <summary className="small">Reports of earlier imports ({earlier.length})</summary>
            <ul className="small" aria-label="Reports of earlier imports" style={{ margin: '4px 0 0' }}>
              {earlier.map((r) => (
                <li key={r.id}><button type="button" className="link-btn" onClick={() => void tried(async () => setReport(await core.zoteroReport(r.id)), 'The report could not be read.')}>{r.library.name}, {shortDate(r.startedAt)}</button>: {r.entries.toLocaleString('en')} entries{r.missing ? `, ${r.missing} file${r.missing === 1 ? '' : 's'} missing` : ''}{r.state === 'done' ? '' : ', not finished'}</li>
              ))}
            </ul>
          </details>
        )}
        {plan && asking && (
          <div className="stack">
            <p className="small" role="status">ResearchBase copies PDFs and other files from these folders. Nothing in them is read before you allow it, and nothing is changed.</p>
            <ul aria-label="Folders to read" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {folders.map((f) => (
                <li key={f.path}>
                  <label className="row small" style={{ gap: 6 }}>
                    <input type="checkbox" checked={f.stored ? allowed.stored : allowed.linked.includes(f.path)} onChange={(e) => setAllowed((a) => (f.stored ? { ...a, stored: e.target.checked } : { ...a, linked: e.target.checked ? [...a.linked, f.path] : a.linked.filter((x) => x !== f.path) }))} />
                    <FolderOpen size={14} aria-hidden />
                    <span style={{ overflowWrap: 'anywhere' }}><code>{f.path}</code> · {f.files.toLocaleString('en')} file{f.files === 1 ? '' : 's'} <span className="muted">{f.stored ? '(Zotero’s own storage)' : '(linked from Zotero; not chosen unless you tick it)'}</span></span>
                  </label>
                </li>
              ))}
            </ul>
            {allowed.stored || allowed.linked.length ? <p className="small muted">Then ResearchBase compares files of the same size with those in your library, so that a PDF you imported before is recognised.</p> : <p className="small">Without a folder, papers come without their files. You can import again later and allow them then.</p>}
          </div>
        )}
        {plan && !asking && (
          <>
            <p className="small" role="status">
              <strong>{plan.library.name}</strong>: {plan.counts.new} new
              {plan.counts.update ? `, ${plan.counts.update} changed in Zotero` : ''}
              {plan.counts.unchanged ? `, ${plan.counts.unchanged} already imported and unchanged` : ''}
              {plan.counts.candidate ? `, ${plan.counts.candidate} may already be in your library` : ''}
              {plan.counts.removed ? `, ${plan.counts.removed} removed in Zotero` : ''}
              {plan.counts.inTrash ? `, ${plan.counts.inTrash} imported earlier and now in Trash` : ''}
              {plan.counts.erased ? `, ${plan.counts.erased} deleted for good here` : ''}
              {plan.counts.notes ? ` · ${plan.counts.notes} note${plan.counts.notes === 1 ? '' : 's'}` : ''}.
              {plan.counts.bare ? ` ${plan.counts.bare} of them ${plan.counts.bare === 1 ? 'is a PDF' : 'are PDFs'} without a record in Zotero; the details are read from the PDF.` : ''}
            </p>
            {opts.files && (
              <p className="small" aria-label="Files">
                Files: {(plan.files.here ?? 0).toLocaleString('en')} on this computer{notHere.map((k) => `, ${plan.files[k]!.toLocaleString('en')} ${FILE_LABEL[k].toLowerCase()}`).join('')}.
                {plan.files['not-here'] ? ' Those not on this computer are downloaded by Zotero when you open them there; import again afterwards.' : ''}
              </p>
            )}
            {plan.others.length > 0 && <p className="small muted">Not part of this import: {plan.others.join(', ')}. Each library of Zotero is imported by itself.</p>}
            {review.length > 0 && (
              <div className="stack" style={{ gap: 4 }}>
                <div className="row-wrap">
                  <strong className="small grow">You may have these already ({review.length}). What you do not decide waits, and is asked again at the next import.</strong>
                  {sure.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setChoices((cs) => ({ ...cs, ...Object.fromEntries(sure.map((r) => [r.itemKey, { itemKey: r.itemKey, action: 'merge' as const, mergeInto: r.suggest! }])) }))}>Merge the {sure.length} that match surely</button>}
                </div>
                <div className="table-wrap" style={{ maxHeight: 240 }}>
                  <table className="table">
                    <thead><tr><th>Item</th><th>Why</th><th>Decision</th></tr></thead>
                    <tbody>
                      {review.slice(0, REVIEW_ROWS).map((r) => (
                        <tr key={r.itemKey}>
                          <td style={{ whiteSpace: 'normal' }}>{r.title}<div className="small muted">{[r.authors, r.year].filter(Boolean).join(' · ')}{r.citationKey ? ` · ${r.citationKey}` : ''}</div></td>
                          <td className="small" style={{ whiteSpace: 'normal' }}>
                            {r.matches.map((m) => (
                              <div key={m.workId}>
                                May be “{(m.title || titles.get(m.workId) || 'Untitled').slice(0, 70)}” ({REASON[m.reason]}
                                {unchecked.has(m.workId) ? '; its details were guessed from its PDF or file name and are not checked: a merge replaces them' : ''})
                              </div>
                            ))}
                          </td>
                          <td>
                            <select
                              className="select"
                              aria-label={`Decision for ${r.title}`}
                              value={actionOf(r)}
                              onChange={(e) => {
                                const v = e.target.value;
                                if (v === 'later') { setChoices((cs) => { const next = { ...cs }; delete next[r.itemKey]; return next; }); return; }
                                setChoices((cs) => ({ ...cs, [r.itemKey]: v.startsWith('merge:') ? { itemKey: r.itemKey, action: 'merge', mergeInto: v.slice(6) } : { itemKey: r.itemKey, action: v as 'import' | 'skip' } }));
                              }}
                            >
                              <option value="later">Decide later</option>
                              <option value="skip">Leave out</option>
                              <option value="import">Import as a new paper</option>
                              {r.matches.map((m) => <option key={m.workId} value={`merge:${m.workId}`}>Merge into “{(m.title || 'Untitled').slice(0, 40)}”</option>)}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {review.length > REVIEW_ROWS && <p className="small muted" style={{ margin: 6 }}>And {review.length - REVIEW_ROWS} more, which wait for the next import.</p>}
                </div>
                <span className="small muted">Merging links the paper to the Zotero item for later updates and fills only the details the paper in your library lacks. When the paper’s details were guessed from its PDF or file name and not yet checked, Zotero’s details replace them.</span>
              </div>
            )}
            {updates.length > 0 && (
              <details open={updates.some((u) => u.kept.length > 0)}>
                <summary className="small">Changed in Zotero ({updates.length})</summary>
                <ul className="small" aria-label="Changed in Zotero" style={{ maxHeight: 200, overflow: 'auto', margin: '4px 0 0' }}>
                  {updates.slice(0, LISTED).map((u) => (
                    <li key={u.itemKey}>
                      {u.title}{u.changes.length ? `: ${u.changes.map((c) => FIELD[c] ?? c).join(', ')} updated` : ''}
                      {u.kept.map((k) => <div key={k.field} className="muted">{k.source === null || k.source === '' || (Array.isArray(k.source) && !k.source.length) ? `The ${FIELD[k.field] ?? k.field} “${String(k.local)}” is kept; Zotero has none now.` : `Your ${FIELD[k.field] ?? k.field} “${String(k.local)}” is kept; Zotero has “${String(k.source)}”.`}</div>)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {fresh.length > 0 && (
              <details open={fresh.length <= 20}>
                <summary className="small">New ({fresh.length})</summary>
                <ul className="small" aria-label="New from Zotero" style={{ maxHeight: 200, overflow: 'auto', margin: '4px 0 0' }}>
                  {fresh.slice(0, LISTED).map((r) => (
                    <li key={r.itemKey}>
                      {r.title}{r.year ? ` (${r.year})` : ''}{r.bare ? ' · a PDF without a record' : ''}{r.citationKey ? ` · ${r.citationKey}` : ''}{!r.bare && r.pdfs ? ` · ${r.pdfs} PDF${r.pdfs === 1 ? '' : 's'}` : ''}{r.notes ? ` · ${r.notes} note${r.notes === 1 ? '' : 's'}` : ''}
                      {r.keyNote && <div className="muted">{r.keyNote}</div>}
                    </li>
                  ))}
                  {fresh.length > LISTED && <li className="muted">and {fresh.length - LISTED} more</li>}
                </ul>
              </details>
            )}
            {binned.length > 0 && (
              <fieldset className="stack" style={{ gap: 4, border: 0, padding: 0, margin: 0 }}>
                <legend className="small"><strong>Imported earlier, now in Trash ({binned.length})</strong>. They are not imported again unless you restore them.</legend>
                <ul className="small" aria-label="Imported earlier, now in Trash" style={{ maxHeight: 160, overflow: 'auto', margin: 0, paddingLeft: 0, listStyle: 'none' }}>
                  {binned.slice(0, LISTED).map((r) => (
                    <li key={r.itemKey}>
                      <label className="row" style={{ gap: 6 }}>
                        <input
                          type="checkbox"
                          checked={choices[r.itemKey]?.action === 'restore'}
                          onChange={(e) => tick(r, 'restore', e.target.checked)}
                        />
                        <span>Restore “{r.title.slice(0, 80)}” from Trash{r.changes.length ? ` and update ${r.changes.map((c) => FIELD[c] ?? c).join(', ')}` : ''}</span>
                      </label>
                    </li>
                  ))}
                  {binned.length > LISTED && <li className="muted">and {binned.length - LISTED} more, left in Trash</li>}
                </ul>
              </fieldset>
            )}
            {erased.length > 0 && (
              <fieldset className="stack" style={{ gap: 4, border: 0, padding: 0, margin: 0 }}>
                <legend className="small"><strong>Deleted for good in ResearchBase ({erased.length})</strong>. They stay away unless you tick them.</legend>
                <ul className="small" aria-label="Deleted for good in ResearchBase" style={{ maxHeight: 160, overflow: 'auto', margin: 0, paddingLeft: 0, listStyle: 'none' }}>
                  {erased.slice(0, LISTED).map((r) => (
                    <li key={r.itemKey}>
                      <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={!!choices[r.itemKey]} onChange={(e) => tick(r, 'import', e.target.checked)} /><span>Import “{r.title.slice(0, 80)}” again</span></label>
                    </li>
                  ))}
                  {erased.length > LISTED && <li className="muted">and {erased.length - LISTED} more, left out</li>}
                </ul>
              </fieldset>
            )}
            {removed.length > 0 && (
              <p className="small">
                {removed.length} paper{removed.length === 1 ? ' was' : 's were'} removed in Zotero. {removed.length === 1 ? 'It stays' : 'They stay'} in ResearchBase with {removed.length === 1 ? 'its' : 'their'} notes, marked as removed at the source.
              </p>
            )}
            {plan.warnings.length > 0 && (
              <details open>
                <summary className="small">Notes on the import ({plan.warnings.length})</summary>
                {/* At most WARNINGS_SHOWN are drawn: a large library can have one or more per item (review M11-13). */}
                <ul className="small" style={{ maxHeight: 160, overflow: 'auto', margin: '4px 0 0' }}>
                  {plan.warnings.slice(0, WARNINGS_SHOWN).map((w, k) => <li key={k}>{w}</li>)}
                  {plan.warnings.length > WARNINGS_SHOWN && <li>…and {(plan.warnings.length - WARNINGS_SHOWN).toLocaleString('en')} more.</li>}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** The measurement as plain text, for a report: counts, times and the requests asked, which name Zotero's keys but no title. */
export function measureText(m: ZoteroMeasureView): string {
  return [`Zotero read: ${m.entries} entries, ${m.timings.length} requests, ${(m.ms / 1000).toFixed(1)} s, slowest ${(m.slowest / 1000).toFixed(1)} s${m.failed ? `; ended with: ${m.failed}` : ''}`,
    ...m.timings.map((t) => `${t.what}\t${t.status}\t${t.entries}\t${t.ms} ms`)].join('\n');
}
