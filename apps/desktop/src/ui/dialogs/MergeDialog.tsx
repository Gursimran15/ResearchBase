import { useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { isConfirmed, keptByState, paperMode } from '@researchbase/domain/ai/privacy';
import { ENTRY_LABEL, isEntryType } from '@researchbase/domain/biblio/fields';
import type { WorkView } from '@researchbase/domain/client';
import { MERGE_FIELDS, mergeOpens, mergeWorks, type MergeChoices, type MergeField, type MergeSide } from '@researchbase/domain/library/mergeWorks';
import type { AiPrivacyMode, EntryType, Id, Work } from '@researchbase/domain/types';
import { Dialog } from '../components/Dialog';
import { authorsFull } from '../format';
import { useCore, useSnap } from '../core';
import { STATUS_OPTIONS } from './WorkDetailsDialog';

type Row = MergeField | 'status' | 'citationKey';
const LABEL: Record<Row, string> = {
  title: 'Title', authors: 'Authors', year: 'Year', venue: 'Journal, conference or publisher', entryType: 'Type', volume: 'Volume', number: 'Issue or number', pages: 'Pages', publisher: 'Publisher', series: 'Series', editors: 'Editors', doi: 'DOI', arxiv: 'arXiv identifier',
  url: 'Link', abstract: 'Abstract', status: 'Publication status', citationKey: 'Citation key',
};
const SOURCE: Record<Work['importedFrom'], string> = {
  pdf: 'From a PDF', zotero: 'From Zotero', bibtex: 'From BibTeX', ris: 'From RIS', 'csl-json': 'From CSL-JSON', csv: 'From a CSV file', json: 'From a ResearchBase file', doi: 'Looked up by DOI',
  arxiv: 'Looked up at arXiv', discover: 'From a search', shared: 'From a group',
};
const AI: Record<AiPrivacyMode, string> = {
  disabled: 'No AI', 'local-only': 'Only a model on this computer', 'lab-only': 'Also my institution’s server', 'cloud-confirm': 'Also a cloud service, ask each time', 'cloud-allowed': 'As in Settings and its projects',
};
const typeLabel = (t: EntryType) => (isEntryType(t) ? ENTRY_LABEL[t] : t);

/** A value as the dialog shows it, or null where there is none: “null” is never shown (U-01). */
function shown(w: Work, f: Row): string | null {
  switch (f) {
    case 'authors': return w.authors.length ? authorsFull(w.authors) : null;
    case 'editors': return w.editors?.length ? authorsFull(w.editors) : null;
    case 'year': return w.year === null ? null : String(w.year);
    case 'entryType': return w.entryType === 'misc' ? null : typeLabel(w.entryType);
    case 'status': return `${STATUS_OPTIONS.find((s) => s.value === w.status)?.label ?? w.status}${w.status === 'unknown' ? '' : isConfirmed(w) ? ' (you said so)' : ' (not confirmed)'}`;
    case 'abstract': return w.abstract.trim() ? `${w.abstract.trim().slice(0, 160)}${w.abstract.trim().length > 160 ? '…' : ''}` : null;
    default: return w[f]?.trim() || null;
  }
}

/** The name of a column: where the record came from, and its file. */
export function recordName(v: WorkView): string {
  const file = v.versions[0]?.version.fileName;
  return `${SOURCE[v.work.importedFrom]}${file ? ` · ${file}` : ' · no file'}`;
}

/** The record to keep unless the person says otherwise: checked details before guessed ones, then the one added first. */
export function betterRecord(a: WorkView, b: WorkView): Id {
  if (!!a.work.metadataReview !== !!b.work.metadataReview) return a.work.metadataReview ? b.work.id : a.work.id;
  return a.work.addedAt <= b.work.addedAt ? a.work.id : b.work.id;
}

/** Whether an identifier or the title says that both records are one paper (U-32). */
export function looksSame(a: Work, b: Work): boolean {
  const id = (x: string | undefined) => x?.trim().toLowerCase() || null;
  const title = (w: Work) => w.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return (!!id(a.doi) && id(a.doi) === id(b.doi)) || (!!id(a.arxiv) && id(a.arxiv) === id(b.arxiv)) || (!!title(a) && title(a) === title(b));
}

/**
 * Two records of one paper become one, field by field (REQ-LIB-04, U-01, U-36). What is shown here is computed by the
 * rule the core applies; only the fields the person chose are sent along.
 */
export function MergeDialog({ a, b, onClose, onMerged }: { a: Id; b: Id; onClose: () => void; onMerged?: (kept: Id) => void }) {
  const snap = useSnap();
  const core = useCore();
  // Held as they were when the dialog opened: a paper that goes meanwhile must not end it with an error.
  const [pair] = useState(() => [a, b].map((id) => snap.works.find((w) => w.work.id === id)) as [WorkView | undefined, WorkView | undefined]);
  const [choices, setChoices] = useState<MergeChoices>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [va, vb] = pair;
  const result = useMemo(() => {
    if (!va || !vb) return null;
    const [keep, other] = betterRecord(va, vb) === va.work.id ? [va, vb] : [vb, va];
    return { keep, other, ...mergeWorks(keep.work, other.work, choices, new Date().toISOString()) };
  }, [va, vb, choices]);
  if (!result) return <Dialog title="Merge two records of one paper" onClose={onClose}><p>One of these papers is no longer in your library.</p></Dialog>;
  const { keep, other, work: merged, from } = result;
  const opens = mergeOpens(keep.work, other.work, merged);
  const rows = ([...MERGE_FIELDS.slice(0, 5), 'citationKey', ...MERGE_FIELDS.slice(5), 'status'] as Row[]).filter((f) => shown(keep.work, f) || shown(other.work, f));
  const merge = async () => {
    setBusy(true);
    setError(null);
    try {
      await core.mergeDuplicates(keep.work.id, other.work.id, choices);
      onMerged?.(keep.work.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The papers could not be merged.');
      setBusy(false);
    }
  };
  const projects = (v: WorkView) => v.projectIds.map((p) => snap.projects.find((x) => x.id === p)?.name).filter(Boolean).join(', ') || 'None';
  const also: [string, (v: WorkView) => string, string][] = [
    ['Files', (v) => v.versions.map((x) => x.version.fileName).join(', ') || 'None', 'All are kept'],
    ['Projects', projects, 'In all of them'],
    ['AI for this paper', (v) => AI[paperMode(v.work)], AI[paperMode(merged)]],
    ['Reading status', (v) => v.reader?.status ?? 'unread', (keep.reader ?? other.reader)?.status ?? 'unread'],
  ];
  return (
    <Dialog
      title="Merge two records of one paper"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void merge()}>{busy ? 'Merging…' : 'Merge into one paper'}</button>
        </>
      }
    >
      {!looksSame(keep.work, other.work) && (
        <p className="callout callout-warn small" role="note">
          <AlertTriangle size={14} aria-hidden /> Nothing in these records says that they are one paper: neither the title nor an identifier agrees. Merge them only if you know it.
        </p>
      )}
      <p className="small">Check that both are the same paper. The marked values are the ones that will be kept; choose another where it is better.</p>
      <table className="table merge-table">
        <thead>
          <tr><th scope="col">Detail</th><th scope="col">{recordName(keep)}</th><th scope="col">{recordName(other)}</th></tr>
        </thead>
        <tbody>
          {rows.map((f) => {
            const [x, y] = [shown(keep.work, f), shown(other.work, f)];
            const choose = x !== y;
            const cell = (side: MergeSide, v: string | null) => (
              <td className={choose && from[f] === side ? 'merge-chosen' : ''}>
                {choose ? (
                  <label className="check">
                    <input type="radio" name={`merge-${f}`} checked={from[f] === side} onChange={() => setChoices((c) => ({ ...c, [f]: side }))} aria-label={`${LABEL[f]}: ${v ?? 'empty'}, ${recordName(side === 'keep' ? keep : other)}`} />
                    <span className={v ? '' : 'muted'}>{v ?? 'empty'}</span>
                  </label>
                ) : v}
              </td>
            );
            return <tr key={f}><th scope="row">{LABEL[f]}</th>{cell('keep', x)}{cell('other', y)}</tr>;
          })}
          {also.map(([label, of, after]) => (
            <tr key={label}><th scope="row">{label}<div className="small muted">Afterwards: {after}</div></th><td>{of(keep)}</td><td>{of(other)}</td></tr>
          ))}
        </tbody>
      </table>
      {opens && (
        <div className="callout callout-warn small" role="alert">
          <AlertTriangle size={14} aria-hidden /> The merged paper would be “{shown(merged, 'status')}”. One of these records says less: {keptByState(keep.work) ?? keptByState(other.work)}. After the merge, the text of this paper may go to a cloud model where your settings allow it.
        </div>
      )}
      <p className="small muted">
        Notes, highlights, files, tags and folders of both are kept. Both citation keys go on meaning this paper. The other record goes to Trash; restoring it from there undoes the merge.
      </p>
      {error && <p className="callout callout-warn small" role="alert">{error}</p>}
    </Dialog>
  );
}
