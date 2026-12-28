import { useMemo, useRef, useState, type DragEvent } from 'react';
import { WhyNot } from '../components/WhyNot';
import { BookOpen, Info } from 'lucide-react';
import type { ReferenceDecision, ReferencePlanItem, ReferencePlanView } from '@researchbase/domain/client';
import { useCore, useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { DestinationPicker, destinationLabel, type Destination } from './common';
import { isRemote, type RemoteCore } from '../../remote/remoteCore';
import './dialogs.css';

/** The largest file read; the core refuses larger ones too (MAX_REFERENCE_FILE). */
const MAX_BYTES = 50 * 1024 * 1024;
const REASON: Record<ReferencePlanItem['matches'][number]['reason'], string> = { doi: 'same DOI', arxiv: 'same arXiv identifier', 'title-author-year': 'same title, first author and year', 'citation-key': 'same citation key' };
/** New records listed by name; the rest are counted. */
const LISTED = 200;
/** Records to decide on shown as rows; the rest follow the choice for all (review M5-10). */
const REVIEW_ROWS = 300;

/** Import a BibTeX, BibLaTeX, RIS, CSL-JSON, CSV or ResearchBase JSON file (REQ-LIB-02, REQ-LIB-03, REQ-LIB-04). */
export function ReferencesDialog({ onClose }: { onClose: () => void }) {
  const core = useCore();
  if (!isRemote(core)) {
    return (
      <Dialog title="Import references" size="sm" onClose={onClose} footer={<button type="button" className="btn btn-primary" onClick={onClose}>Close</button>}>
        <p>The demonstration does not read files. In the application, BibTeX, BibLaTeX, RIS, CSL-JSON and CSV files are read on this computer, and you decide on every reference that may already be in your library before anything is imported.</p>
      </Dialog>
    );
  }
  return <ReferencesImport core={core} onClose={onClose} />;
}

type Choice = { action: ReferenceDecision['action']; mergeInto?: string };
/** The choice for every record to decide on that has no choice of its own. */
type ForAll = 'skip' | 'import' | 'merge';

/** The dialog for the application; `core` is the two calls it needs, so tests can give their own. */
export function ReferencesImport({ core, onClose, given }: { core: Pick<RemoteCore, 'planReferences' | 'applyReferences'>; onClose: () => void; /** Planned already, as from a search. */ given?: ReferencePlanView }) {
  const snap = useSnap();
  const [plan, setPlan] = useState<ReferencePlanView | null>(given ?? null);
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [forAll, setForAll] = useState<ForAll>('skip');
  const [dest, setDest] = useState<Destination>({ projectId: null, collectionId: null });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const titles = useMemo(() => new Map(snap.works.map((w) => [w.work.id, w.work.title])), [snap.works]);
  const titleOf = (id: string) => titles.get(id) || 'Untitled paper';
  /** Papers whose details were read from a PDF or a file name and not yet checked: a merge replaces them (D-52). */
  const unchecked = useMemo(() => new Set(snap.works.filter((w) => w.work.metadataReview).map((w) => w.work.id)), [snap.works]);

  const read = async (f: File | undefined) => {
    if (!f) return;
    setProblem(null);
    if (f.size > MAX_BYTES) { setProblem(`${f.name} is larger than 50 MB.`); return; }
    setBusy(true);
    try {
      const p = await core.planReferences(f.name, await f.arrayBuffer());
      setPlan(p);
      setChoices({});
      setForAll('skip');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The file could not be read.');
    } finally {
      setBusy(false);
    }
  };

  const review = useMemo(() => plan?.items.filter((i) => i.kind !== 'new') ?? [], [plan]);
  const fresh = useMemo(() => plan?.items.filter((i) => i.kind === 'new') ?? [], [plan]);
  const byDefault = (it: ReferencePlanItem): Choice => {
    if (it.kind === 'new') return { action: 'import' };
    // In bulk, only a match by DOI or arXiv identifier is merged; a title or a citation key alone is decided one by one
    // (review M6-04).
    if (forAll === 'merge') {
      const m = it.kind === 'candidate' ? it.matches.find((x) => x.reason === 'doi' || x.reason === 'arxiv') : undefined;
      return m ? { action: 'merge', mergeInto: m.workId } : { action: 'skip' };
    }
    return { action: forAll };
  };
  const choiceOf = (it: ReferencePlanItem): Choice => choices[it.index] ?? byDefault(it);
  const total = plan ? plan.items.filter((it) => choiceOf(it).action !== 'skip').length : 0;

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    setProblem(null);
    try {
      // Every record whose choice differs from what the core does without one (import new, skip the rest).
      const decisions: ReferenceDecision[] = [];
      for (const it of plan.items) {
        const c = choiceOf(it);
        if (c.action === (it.kind === 'new' ? 'import' : 'skip') && !choices[it.index]) continue;
        decisions.push({ index: it.index, action: c.action, ...(c.mergeInto ? { mergeInto: c.mergeInto } : {}) });
      }
      await core.applyReferences(plan.planId, decisions, dest);
      onClose();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The import failed.');
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Import references"
      size="xl"
      onClose={onClose}
      footer={
        <>
          <span className="muted small grow">Destination: {destinationLabel(snap, dest)} · stays on this computer</span>
          {plan && !given && <button type="button" className="btn" disabled={busy} onClick={() => { setPlan(null); setProblem(null); }}>Choose another file</button>}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          {plan && (
            <><WhyNot when={!busy && total === 0} id="why-referencesdialog-114">{'Nothing new to import: every reference is in your library already or not chosen.'}</WhyNot>
            <button type="button" className="btn btn-primary" aria-describedby={(!busy && total === 0) ? 'why-referencesdialog-114' : undefined} disabled={busy || total === 0} onClick={() => void apply()}>
              {busy ? 'Importing…' : `Import ${total}`}
            </button></>
          )}
        </>
      }
    >
      <div className="stack">
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        {!plan ? (
          <>
            <div
              className={`dropzone ${over ? 'is-over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setOver(true); }}
              onDragLeave={() => setOver(false)}
              onDrop={(e: DragEvent) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}
            >
              <BookOpen size={28} aria-hidden />
              <strong>Drop a bibliography file here</strong>
              <span className="small">BibTeX or BibLaTeX (.bib), RIS, CSL-JSON, CSV, or ResearchBase JSON. Nothing is imported until you confirm.</span>
              <button type="button" className="btn" style={{ marginTop: 6 }} disabled={busy} onClick={() => inputRef.current?.click()}>
                {busy ? 'Reading…' : 'Choose a file…'}
              </button>
              <input ref={inputRef} type="file" accept=".bib,.bibtex,.biblatex,.ris,.json,.csv,.txt" hidden data-testid="references-input" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
            </div>
            <div className="callout small">
              <Info size={14} aria-hidden />
              <span>The file is read on this computer. Titles keep their capitals, TeX accents become letters, and citation keys are kept as the file gives them. References without a PDF can have one added later.</span>
            </div>
          </>
        ) : (
          <>
            <p className="small" role="status">
              <strong>{plan.fileName}</strong> ({plan.formatLabel}): {plan.counts.new} new
              {plan.counts.candidate ? `, ${plan.counts.candidate} may already be in your library` : ''}
              {plan.counts.repeated ? `, ${plan.counts.repeated} repeated in the file` : ''}
              {plan.errorCount ? `, ${plan.errorCount} could not be read` : ''}.
            </p>
            {plan.errors.length > 0 && (
              <div className="callout callout-warn small" role="alert">
                <div>
                  <strong>Not imported: </strong>these entries could not be read. The others are not affected.
                  <ul aria-label="Entries that could not be read" style={{ margin: '4px 0 0', maxHeight: 140, overflow: 'auto' }}>
                    {plan.errors.map((e, k) => <li key={k}>{e.entry}: {e.message}</li>)}
                  </ul>
                </div>
              </div>
            )}
            {review.length > 0 && (
              <div className="stack" style={{ gap: 4 }}>
                <strong className="small">Decide on these ({review.length}). They are skipped unless you choose otherwise.</strong>
                <div className="row small" style={{ gap: 6, alignItems: 'center' }}>
                  <label htmlFor="ref-for-all">For all without a choice of their own:</label>
                  <select id="ref-for-all" className="select" value={forAll} onChange={(e) => setForAll(e.target.value as ForAll)}>
                    <option value="skip">Skip</option>
                    <option value="import">Import as new papers</option>
                    <option value="merge">Merge each into its match by DOI or arXiv identifier (skip the others)</option>
                  </select>
                </div>
                <div className="table-wrap" style={{ maxHeight: 260 }}>
                  <table className="table">
                    <thead><tr><th>Reference</th><th>Why</th><th>Decision</th></tr></thead>
                    <tbody>
                      {review.slice(0, REVIEW_ROWS).map((it) => {
                        const c = choiceOf(it);
                        const value = c.action === 'merge' ? `merge:${c.mergeInto}` : c.action;
                        return (
                          <tr key={it.index}>
                            <td style={{ whiteSpace: 'normal' }}>{it.title || 'Untitled'}<div className="small muted">{[it.authors, it.year].filter(Boolean).join(' · ')}{it.citationKey ? ` · ${it.citationKey}` : ''}</div></td>
                            <td className="small" style={{ whiteSpace: 'normal' }}>
                              {it.kind === 'repeated'
                                ? `Same identifier as record ${(it.repeatedOf ?? 0) + 1} of this file`
                                : it.matches.map((m) => (
                                    <div key={m.workId}>
                                      May be “{titleOf(m.workId).slice(0, 70)}” ({REASON[m.reason]}
                                      {unchecked.has(m.workId) ? '; its details were guessed from its PDF or file name and are not checked: a merge replaces them' : ''})
                                    </div>
                                  ))}
                            </td>
                            <td>
                              <select
                                className="select"
                                aria-label={`Decision for ${it.title || 'Untitled'}`}
                                value={value}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setChoices((cs) => ({ ...cs, [it.index]: v.startsWith('merge:') ? { action: 'merge', mergeInto: v.slice(6) } : { action: v as 'import' | 'skip' } }));
                                }}
                              >
                                <option value="skip">Skip</option>
                                <option value="import">Import as a new paper</option>
                                {it.matches.map((m) => <option key={m.workId} value={`merge:${m.workId}`}>Merge into “{titleOf(m.workId).slice(0, 40)}”</option>)}
                              </select>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {review.length > REVIEW_ROWS && <p className="small muted" style={{ margin: 6 }}>And {review.length - REVIEW_ROWS} more, decided by the choice for all.</p>}
                </div>
                <span className="small muted">Merging fills only the details the paper in your library lacks, and keeps the file’s citation key as an alias. When the paper’s details were read from its PDF and not yet checked, the file’s details replace them.</span>
              </div>
            )}
            {fresh.length > 0 && (
              <details open={fresh.length <= 20}>
                <summary className="small">New references ({fresh.length}){plan.counts.keyConflicts ? ` · ${plan.counts.keyConflicts} use a citation key another paper uses` : ''}</summary>
                <ul className="small" aria-label="New references" style={{ maxHeight: 200, overflow: 'auto', margin: '4px 0 0' }}>
                  {fresh.slice(0, LISTED).map((it) => (
                    <li key={it.index}>
                      {it.title || 'Untitled'}{it.year ? ` (${it.year})` : ''}{it.citationKey ? ` · ${it.citationKey}` : ''}
                      {it.keyCollision.length > 0 && <span className="muted"> · key also used by {it.keyCollision.map((k) => `“${k.title.slice(0, 50)}”`).join(', ')}; kept, and told apart when you export</span>}
                    </li>
                  ))}
                  {fresh.length > LISTED && <li className="muted">and {fresh.length - LISTED} more</li>}
                </ul>
              </details>
            )}
            {plan.warnings.length > 0 && (
              <details>
                <summary className="small">Notes on the file ({plan.warnings.length})</summary>
                <ul className="small" style={{ maxHeight: 160, overflow: 'auto', margin: '4px 0 0' }}>{plan.warnings.map((w, k) => <li key={k}>{w}</li>)}</ul>
              </details>
            )}
            <div className="field">
              <label htmlFor="ref-dest">Add to</label>
              <DestinationPicker id="ref-dest" snap={snap} value={dest} onChange={setDest} />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
