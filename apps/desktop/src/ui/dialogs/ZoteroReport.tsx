import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { FILE_LABEL, isMissing, KIND_LABEL, reportCsv, RESULT_LABEL, type ZoteroLine, type ZoteroReport, type ZoteroResult } from '@researchbase/domain/biblio/zoteroReport';
import { useSnap } from '../core';
import { useNav } from '../nav';
import { Pill, Segmented } from '../components/bits';
import { AddPdf } from './AddPdf';
import { CheckDetailsDialog } from './CheckDetailsDialog';
import { saveTextFile } from './common';

const ROWS = 200;
const TONE: Record<ZoteroResult, 'ok' | 'neutral' | 'muted' | 'warn' | 'danger'> = { new: 'ok', updated: 'ok', joined: 'ok', unchanged: 'neutral', waiting: 'warn', 'left-out': 'muted', failed: 'danger' };
const MANY: Record<ZoteroLine['kind'], string> = { paper: 'Papers', file: 'Files', note: 'Notes', mark: 'Annotations', unreadable: 'Entries that could not be read' };
const STATE: Record<ZoteroReport['state'], string> = { running: 'Still running', done: 'Finished', stopped: 'Stopped', broken: 'Ended with the program before it was finished' };

type Show = 'attention' | 'all';
const needs = (l: ZoteroLine) => l.result === 'failed' || l.result === 'waiting' || isMissing(l);

/** What became of every entry of Zotero (REQ-ZOT-09): nothing is left out of the count, and every reason is said. */
export function ZoteroReportView({ report, onClose }: { report: ZoteroReport; onClose: () => void }) {
  const snap = useSnap();
  const nav = useNav();
  const attention = useMemo(() => report.rows.filter(needs).length, [report]);
  const [show, setShow] = useState<Show>(attention ? 'attention' : 'all');
  const [words, setWords] = useState('');
  const [most, setMost] = useState(ROWS);
  // What belongs to a paper stands below it, as in Zotero.
  const ordered = useMemo(() => {
    const below = new Map<string, ZoteroLine[]>();
    const keys = new Set(report.rows.map((r) => r.key));
    const roots: ZoteroLine[] = [];
    for (const r of report.rows) if (r.parent && keys.has(r.parent)) (below.get(r.parent) ?? below.set(r.parent, []).get(r.parent)!).push(r); else roots.push(r);
    const out: { line: ZoteroLine; depth: number }[] = [];
    const walk = (l: ZoteroLine, depth: number) => { if (depth > 5) return; out.push({ line: l, depth }); for (const c of below.get(l.key) ?? []) walk(c, depth + 1); };
    for (const r of roots) walk(r, 0);
    return out;
  }, [report]);
  const rows = useMemo(() => {
    const q = words.trim().toLowerCase();
    return ordered.filter(({ line: l }) => (show === 'all' || needs(l)) && (!q || [l.title, l.reason, ...(l.folders ?? [])].some((t) => t.toLowerCase().includes(q))));
  }, [ordered, show, words]);
  const works = useMemo(() => new Map(snap.works.map((w) => [w.work.id, w])), [snap.works]);
  // Papers that Zotero gave with empty fields and that carry a PDF: the PDF may say more (Run 4 W1.6). Zotero's own values
  // are never overwritten; the table offers what the PDF says, with *Use* per field.
  const sparse = useMemo(() => [...new Set(report.rows.filter((l) => l.kind === 'paper' && l.workId && l.result !== 'failed' && l.result !== 'left-out').map((l) => l.workId!))]
    .map((id) => works.get(id)).filter((w) => w !== undefined && w.versions.length > 0 && (!w.work.authors.length || w.work.year === null || !w.work.venue.trim() || (!w.work.doi && !w.work.arxiv)))
    .map((w) => w!.work.id), [report, works]);
  const [comparing, setComparing] = useState(false);
  return (
    <div className="stack" data-testid="zotero-report">
      {comparing && <CheckDetailsDialog workIds={sparse} onClose={() => setComparing(false)} />}
      <p className="small" role="status">
        <strong>{report.library.name}</strong> · {STATE[report.state]} · {report.entries.toLocaleString('en')} {report.entries === 1 ? 'entry' : 'entries'} in Zotero, each with one line here
        {attention ? <> · <strong>{attention.toLocaleString('en')} to look at</strong></> : ''}
      </p>
      <table className="table" aria-label="What became of them" style={{ width: 'auto' }}>
        <tbody>
          {(Object.keys(MANY) as ZoteroLine['kind'][]).filter((k) => Object.keys(report.sums[k]).length).map((k) => (
            <tr key={k}>
              <th scope="row">{MANY[k]}</th>
              <td><span className="row-wrap">{(Object.keys(RESULT_LABEL) as ZoteroResult[]).filter((r) => report.sums[k][r]).map((r) => <Pill key={r} tone={TONE[r]}>{report.sums[k][r]!.toLocaleString('en')} {RESULT_LABEL[r].toLowerCase()}</Pill>)}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      {sparse.length > 0 && (
        <p className="small" role="note" data-testid="zotero-sparse">
          {sparse.length === 1 ? '1 paper' : `${sparse.length.toLocaleString('en')} papers`} came from Zotero with empty authors, year, venue or identifier, and {sparse.length === 1 ? 'has' : 'have'} a PDF that may say more.{' '}
          <button type="button" className="btn btn-sm" onClick={() => setComparing(true)}>Compare with the PDFs…</button>
          <span className="muted"> Zotero’s values are kept; you choose what to take over.</span>
        </p>
      )}
      {report.notes.length > 0 && <ul className="small" aria-label="Notes on the import" style={{ margin: 0 }}>{report.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <div className="row-wrap">
        <Segmented<Show> label="Show" value={show} onChange={(v) => { setShow(v); setMost(ROWS); }} options={[{ value: 'attention', label: `To look at (${attention})` }, { value: 'all', label: `Everything (${report.lines})` }]} />
        <input className="input grow" type="search" aria-label="Find in the report" placeholder="Find a title, a reason or a folder" value={words} onChange={(e) => { setWords(e.target.value); setMost(ROWS); }} />
        <button type="button" className="btn btn-sm" onClick={() => saveTextFile('zotero-import.csv', reportCsv(report.rows), 'text/csv')}><Download size={13} aria-hidden /> Save as CSV</button>
      </div>
      <div className="table-wrap" style={{ maxHeight: 340 }}>
        <table className="table" aria-label="Entries of Zotero">
          <thead><tr><th>Entry</th><th>Result</th><th>Why</th><th /></tr></thead>
          <tbody>
            {rows.slice(0, most).map(({ line: l, depth }) => {
              const w = l.workId ? works.get(l.workId) : undefined;
              return (
                <tr key={l.key}>
                  <td style={{ whiteSpace: 'normal', paddingLeft: 8 + (words || show === 'attention' ? 0 : depth * 18) }}>
                    {l.title || <span className="muted">{l.kind === 'mark' ? 'Without words' : 'Without a title'}</span>}
                    <div className="small muted">{[KIND_LABEL[l.kind], l.file ? FILE_LABEL[l.file] : '', ...(l.folders ?? [])].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td><Pill tone={TONE[l.result]}>{RESULT_LABEL[l.result]}</Pill></td>
                  <td className="small" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{l.reason}</td>
                  <td>
                    {w && l.kind === 'paper' && <button type="button" className="btn btn-sm" aria-label={`Open ${l.title || 'the paper'}`} onClick={() => { onClose(); nav.openPaper(w.work.id); }}>Open</button>}
                    {w && l.kind === 'file' && isMissing(l) && w.versions.length === 0 && <AddPdf workId={w.work.id} />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="small muted" style={{ margin: 8 }}>{words ? 'Nothing here has these words.' : 'Nothing needs your attention.'}</p>}
        {rows.length > most && <button type="button" className="btn btn-sm" style={{ margin: 6 }} onClick={() => setMost((n) => n + ROWS)}>Show more ({(rows.length - most).toLocaleString('en')} left)</button>}
      </div>
    </div>
  );
}
