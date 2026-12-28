import { useMemo, useState } from 'react';
import { formatAuthorLines, parseAuthorLines } from '@researchbase/domain/biblio/authors';
import { isEntryType } from '@researchbase/domain/biblio/fields';
import type { WorkPatch } from '@researchbase/domain/client';
import { proposalsFor, type ReadProposal } from '@researchbase/domain/library/readDetails';
import type { Author, EntryType, Id, Work } from '@researchbase/domain/types';
import { isRemote } from '../../remote/remoteCore';
import { useCapability } from '../capabilities';
import { Dialog } from '../components/Dialog';
import { useCore, useSnap } from '../core';
import { plural } from '../format';
import { LookUpDialog } from './LookUpDialog';
import { FIELD_NAME, PdfSays, shownValue, usePdfDetails } from './pdfSays';
import { ServicesSay, sureOf, useCompletion } from './servicesSay';
import { TYPE_OPTIONS } from './WorkDetailsDialog';
import './dialogs.css';

const ON_A_PAGE = 20;

/** What has no column of its own: shown below the title once it was taken over. */
const MORE = ['volume', 'number', 'pages', 'publisher', 'series', 'editors', 'doi', 'arxiv', 'url', 'abstract', 'openalex'] as const;

interface Draft { title: string; authors: string; year: string; venue: string; entryType: EntryType; more: Pick<WorkPatch, (typeof MORE)[number]> }
const draftOf = (w: Work): Draft => ({ title: w.title, authors: formatAuthorLines(w.authors), year: w.year === null ? '' : String(w.year), venue: w.venue, entryType: w.entryType, more: {} });

function problemOf(d: Draft): string | null {
  const y = d.year.trim() === '' ? null : Number(d.year);
  if (!d.title.trim()) return 'The title is empty.';
  if (y !== null && (!Number.isInteger(y) || y < 1000 || y > 2200)) return 'The year must be a whole number such as 2024, or empty.';
  return parseAuthorLines(d.authors).errors[0] ?? null;
}

const SOURCE: Record<string, string> = { pdf: 'PDF', folder: 'PDF', zotero: 'Zotero', bibtex: 'File', ris: 'File', 'csl-json': 'File', csv: 'File', json: 'File', doi: 'Lookup', arxiv: 'Lookup' };
const sourceOf = (w: Work) => (w.metadataReview === 'file-name' ? 'File name' : w.metadataReview === 'pdf' ? 'PDF' : `${SOURCE[w.importedFrom] ?? w.importedFrom}, checked`);

/**
 * The details of many papers in one table, to correct or confirm (U-02 to U-04). Only ticked papers are saved, and each
 * then counts as checked. What the PDF gives beside is offered, never filled in for a paper that somebody has checked.
 */
export function CheckDetailsDialog({ workIds, lookUp, onClose }: { workIds: Id[]; /** Begins with what would be sent to look them up. */ lookUp?: boolean; onClose: () => void }) {
  const core = useCore();
  const snap = useSnap();
  // The papers it was opened for: one that was saved stays until the page is left, so that nothing moves under the hand.
  const [ids, setIds] = useState(workIds);
  const [page, setPage] = useState(0);
  const [drafts, setDrafts] = useState<Map<Id, Draft>>(new Map());
  const [ticked, setTicked] = useState<Set<Id>>(new Set());
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const online = useCapability('identifierLookup') && isRemote(core) ? core : null;
  const [asking, setAsking] = useState<{ ids: Id[]; titles: boolean } | null>(lookUp && online ? { ids: workIds, titles: false } : null);
  const services = useCompletion();
  const told = useMemo(() => new Map((services.view?.found ?? []).map((f) => [f.workId, f])), [services.view]);

  const byId = useMemo(() => new Map(snap.works.map((w) => [w.work.id, w])), [snap.works]);
  const papers = ids.map((id) => byId.get(id)).filter((w) => w !== undefined);
  const pages = Math.max(1, Math.ceil(papers.length / ON_A_PAGE));
  const at = Math.min(page, pages - 1);
  const here = papers.slice(at * ON_A_PAGE, (at + 1) * ON_A_PAGE);
  const reading = here.filter((w) => w.versions.some((v) => v.version.text?.state === 'pending')).length;
  const found = usePdfDetails(here.filter((w) => w.versions.length > 0).map((w) => w.work.id), reading);

  const draft = (w: Work) => drafts.get(w.id) ?? draftOf(w);
  const tick = (id: Id, on: boolean) => setTicked((t) => { const n = new Set(t); if (on) n.add(id); else n.delete(id); return n; });
  // A row that was changed is meant to be saved.
  const edit = (w: Work, change: Partial<Draft>) => { setDrafts((d) => new Map(d).set(w.id, { ...(d.get(w.id) ?? draftOf(w)), ...change })); tick(w.id, true); setSaid(null); };
  const use = (w: Work, ps: ReadProposal[]) => {
    const change: Partial<Draft> = {};
    for (const p of ps) {
      if (p.field === 'authors') change.authors = formatAuthorLines(p.value as Author[]);
      else if (p.field === 'title' || p.field === 'venue') change[p.field] = p.value as string;
      else if (p.field === 'year') change.year = String(p.value);
      else if (p.field === 'entryType') change.entryType = p.value as EntryType;
      else change.more = { ...(change.more ?? draft(w).more), [p.field]: p.value };
    }
    edit(w, change);
  };
  /** The paper as the form has it now. */
  const asItStands = (w: Work): Work => {
    const d = draft(w);
    return { ...w, ...d.more, title: d.title, authors: parseAuthorLines(d.authors).authors, year: d.year.trim() ? Number(d.year) : null, venue: d.venue, entryType: d.entryType };
  };
  const offers = (w: Work): ReadProposal[] => {
    const m = found.get(w.id);
    if (!m) return [];
    return proposalsFor(asItStands(w), m).filter((p) => p.fills || (!!w.metadataReview && !(p.field === 'title' && !p.sure && w.metadataReview === 'pdf')));
  };

  const chosen = here.filter((w) => ticked.has(w.work.id));
  const wrong = chosen.map((w) => problemOf(draft(w.work))).find(Boolean) ?? null;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await core.saveDetails(chosen.map(({ work }) => {
        const d = draft(work);
        return { workId: work.id, patch: { title: d.title.trim(), authors: parseAuthorLines(d.authors).authors, year: d.year.trim() ? Number(d.year) : null, venue: d.venue.trim(), ...d.more, ...(d.entryType === work.entryType ? {} : { entryType: d.entryType }) } };
      }));
      const done = new Set(chosen.map((w) => w.work.id));
      services.forget([...done]);
      const left = ids.filter((id) => !done.has(id) && byId.has(id));
      setIds(left);
      setTicked((t) => new Set([...t].filter((id) => !done.has(id))));
      setDrafts((d) => new Map([...d].filter(([id]) => !done.has(id))));
      setSaid(`${plural(done.size, 'paper')} saved as checked.`);
      if (!left.length) onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The details could not be saved.');
    } finally {
      setBusy(false);
    }
  };
  const again = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await core.readDetailsAgain(papers.map((w) => w.work.id));
      setSaid([
        r.changed.length ? `${plural(r.changed.length, 'paper')} changed` : 'Nothing changed',
        r.checked ? `${plural(r.checked, 'paper')} left as checked; what the PDF gives for empty fields is shown` : '',
        r.noText ? `${plural(r.noText, 'paper')} without a PDF whose text was read` : '',
      ].filter(Boolean).join('. ') + '.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The PDFs could not be read again.');
    } finally {
      setBusy(false);
    }
  };
  const surely = papers.map(({ work }) => ({ work, ps: sureOf(asItStands(work), told.get(work.id)) })).filter((x) => x.ps.length);
  const running = services.view?.running ? services.view : null;
  const allHere = here.length > 0 && chosen.length === here.length;

  if (asking && online) return <LookUpDialog core={online} workIds={asking.ids} titles={asking.titles} onStart={() => { setAsking(null); services.again(); }} onClose={() => setAsking(null)} />;
  return (
    <Dialog
      title={`Check the details of ${plural(papers.length, 'paper')}`}
      onClose={onClose}
      size="xl"
      footer={
        <>
          <button type="button" className="btn" disabled={busy} title="Reads title, authors, year and the rest again from the text of the PDFs. Only details nobody has checked are replaced. Citation keys stay." onClick={() => void again()}>Read the PDFs again</button>
          {online && <button type="button" className="btn" disabled={busy || !!running} title="Asks Crossref, arXiv and OpenAlex. You see first what would be sent." onClick={() => setAsking({ ids: papers.map((w) => w.work.id), titles: false })}>Look up online…</button>}
          <span className="small grow" role="status">{said ?? (wrong ? `One ticked paper cannot be saved: ${wrong}` : '')}</span>
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="button" className="btn btn-primary" data-why="label" disabled={busy || !chosen.length || !!wrong} onClick={() => void save()}>{chosen.length ? `Save ${plural(chosen.length, 'paper')}` : 'Tick the papers to save'}</button>
        </>
      }
    >
      <p className="small" style={{ marginTop: 0 }}>
        Compare each row with the paper, correct it, and tick it. Ticked papers are saved and count as checked. Others stay as they are.
        {reading > 0 && ` The text of ${plural(reading, 'PDF')} is still being read.`}
      </p>
      {error && <p className="callout callout-warn small" role="alert">{error}</p>}
      {running && (
        <div className="callout small row" role="status">
          <span className="grow">Looking up: {running.done} of {running.total}. You can go on working, also outside this table.</span>
          <button type="button" className="btn btn-sm" onClick={services.stop}>Stop</button>
        </div>
      )}
      {surely.length > 0 && (
        <p className="callout small">
          {plural(surely.length, 'paper')} surely {surely.length === 1 ? 'matches' : 'match'} what a service knows.{' '}
          <button type="button" className="link-btn" onClick={() => { for (const x of surely) use(x.work, x.ps); setSaid(`Filled in for ${plural(surely.length, 'paper')}. Look at the rows, then save.`); }}>Fill in what is missing or unchecked</button>
        </p>
      )}
      <div className="table-wrap check-table-wrap">
        <table className="table check-table">
          <thead>
            <tr>
              <th><input type="checkbox" aria-label="Tick all papers on this page" checked={allHere} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && !allHere; }} onChange={(e) => setTicked((t) => { const n = new Set(t); for (const w of here) if (e.target.checked) n.add(w.work.id); else n.delete(w.work.id); return n; })} /></th>
              <th>Title</th><th>Authors, one per line</th><th>Year</th><th>Appeared in</th><th>Type</th><th>Source</th>
            </tr>
          </thead>
          <tbody>
            {here.map(({ work: w }) => {
              const d = draft(w);
              const name = w.title || 'Untitled paper';
              const problem = ticked.has(w.id) ? problemOf(d) : null;
              return (
                <tr key={w.id} className={ticked.has(w.id) ? 'is-selected' : ''}>
                  <td><input type="checkbox" aria-label={`Save ${name}`} checked={ticked.has(w.id)} onChange={(e) => tick(w.id, e.target.checked)} /></td>
                  <td className="check-title">
                    <textarea className="input" rows={2} aria-label={`Title of ${name}`} value={d.title} onChange={(e) => edit(w, { title: e.target.value.replace(/\n/g, ' ') })} />
                    <PdfSays proposals={offers(w)} onUse={(p) => use(w, [p])} />
                    <ServicesSay w={asItStands(w)} found={told.get(w.id)} onUse={(ps) => use(w, ps)} onForget={() => services.forget([w.id])} onByTitle={() => setAsking({ ids: [w.id], titles: true })} />
                    {MORE.some((f) => d.more[f] !== undefined) && <div className="small muted">Also to save: {MORE.flatMap((f) => (d.more[f] === undefined ? [] : [`${FIELD_NAME[f]} ${shownValue({ field: f, value: d.more[f]! })}`])).join(' · ')}</div>}
                    {problem && <div className="small" role="alert" style={{ color: 'var(--warn)' }}>{problem}</div>}
                  </td>
                  <td className="check-authors"><textarea className="input" rows={Math.min(5, Math.max(2, d.authors.split('\n').length))} aria-label={`Authors of ${name}`} placeholder="Family, Given" value={d.authors} onChange={(e) => edit(w, { authors: e.target.value })} /></td>
                  <td><input className="input check-year" inputMode="numeric" aria-label={`Year of ${name}`} value={d.year} onChange={(e) => edit(w, { year: e.target.value })} /></td>
                  <td className="check-venue"><textarea className="input" rows={2} aria-label={`Journal or conference of ${name}`} value={d.venue} onChange={(e) => edit(w, { venue: e.target.value.replace(/\n/g, ' ') })} /></td>
                  <td>
                    <select className="select" aria-label={`Type of ${name}`} value={d.entryType} onChange={(e) => edit(w, { entryType: e.target.value as EntryType })}>
                      {!isEntryType(d.entryType) && <option value={d.entryType}>Other ({d.entryType})</option>}
                      {TYPE_OPTIONS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                  </td>
                  <td className="small muted">{sourceOf(w)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="row small" style={{ marginTop: 8 }}>
          <button type="button" className="btn btn-sm" disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</button>
          <span>Page {at + 1} of {pages}</span>
          <button type="button" className="btn btn-sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</button>
          {ticked.size > chosen.length && <span className="muted">{plural(ticked.size - chosen.length, 'ticked paper')} on other pages {ticked.size - chosen.length === 1 ? 'is' : 'are'} not saved yet.</span>}
        </div>
      )}
    </Dialog>
  );
}
