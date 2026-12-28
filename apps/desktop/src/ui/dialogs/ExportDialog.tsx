import { useMemo, useState } from 'react';
import { AlertTriangle, Copy, Download, Info } from 'lucide-react';
import { exportBib, exportTex, type Dialect, type TexForm } from '@researchbase/domain/biblio/bibtex';
import { exportCslJson, exportCsv, exportJson, exportMarkdown, exportRis, FORMAT_NOTES, toBibRecord, type InterchangeFormat } from '@researchbase/domain/biblio/interchange';
import type { Id } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { Segmented } from '../components/bits';
import { reportHtml } from '@researchbase/domain/biblio/report';
import { citationCheck } from '@researchbase/domain/biblio/citationCheck';
import { CheckDetailsDialog } from './CheckDetailsDialog';
import { desktopBridge } from '../../remote/bridge';
import { isRemote } from '../../remote/remoteCore';
import { wasCited } from '../shell/FirstSteps';
import { copyText, libraryKeys, saveBytes, saveTextFile } from './common';
import { filesHere, megabytes, saveArchive } from './saveArchive';
import './dialogs.css';

type Output = 'bib' | 'tex' | 'other' | 'zip' | 'report';

/** The interchange formats (REQ-EXP-05): file name, media type and writer. */
const OTHER: Record<InterchangeFormat, { label: string; file: string; mime: string; write: (r: Parameters<typeof exportRis>[0]) => string }> = {
  ris: { label: 'RIS', file: 'references.ris', mime: 'application/x-research-info-systems', write: exportRis },
  'csl-json': { label: 'CSL-JSON', file: 'references.json', mime: 'application/vnd.citationstyles.csl+json', write: exportCslJson },
  csv: { label: 'CSV (spreadsheet)', file: 'references.csv', mime: 'text/csv', write: exportCsv },
  json: { label: 'ResearchBase JSON', file: 'researchbase-works.json', mime: 'application/json', write: exportJson },
  markdown: { label: 'Markdown list', file: 'references.md', mime: 'text/markdown', write: (r) => exportMarkdown(r) },
};

/** Export BibTeX / BibLaTeX / TeX and the interchange formats for the given works (REQ-EXP-01/02/04/05/06, P1-7). */
export function ExportDialog({ workIds, onClose, title }: { workIds: Id[]; onClose: () => void; title?: string }) {
  const snap = useSnap();
  const core = useCore();
  const [output, setOutput] = useState<Output>('bib');
  const [dialect, setDialect] = useState<Dialect>('bibtex');
  const [form, setForm] = useState<TexForm>('combined');
  const [other, setOther] = useState<InterchangeFormat>('ris');
  const [status, setStatus] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  const [reportTitle, setReportTitle] = useState('Papers');
  const [abstracts, setAbstracts] = useState(true);
  /** Off at first: an archive is often made for someone else. */
  const [mine, setMine] = useState(false);
  // The desktop prints the report to PDF; elsewhere (the browser demonstration) the same page is saved as HTML.
  const printer = desktopBridge()?.printPdf ? desktopBridge() : null;

  // Citation order follows the caller's order; keys never depend on it.
  const works = useMemo(() => workIds.map((id) => snap.works.find((w) => w.work.id === id)?.work).filter((w): w is NonNullable<typeof w> => !!w), [workIds, snap.works]);
  const taken = useMemo(() => libraryKeys(core, snap), [core, snap]);
  const result = useMemo(() => {
    if (output === 'bib') {
      const bib = exportBib(works, dialect, taken);
      return { text: bib.text, bib };
    }
    if (output === 'report') {
      const lines = works.map((w, i) => `${i + 1}. ${w.title || 'Untitled'}${w.year ? ` (${w.year})` : ''}`);
      return { text: [reportTitle.trim() || 'Papers', '', ...lines].join('\n'), bib: { text: '', warnings: [], proposedKeys: {} as Record<Id, string> } };
    }
    if (output === 'zip') {
      // The archive's own .bib is BibLaTeX; its preview is the list of what goes in (REQ-EXP-05).
      const lines = works.map((w) => {
        const files = snap.works.find((x) => x.work.id === w.id)?.versions.filter((v) => v.fileAvailable && v.downloaded !== false) ?? [];
        return `${w.citationKey || w.title.slice(0, 60)}: ${files.length ? files.map((v) => v.version.fileName).join(', ') : 'no file on this computer'}`;
      });
      return { text: lines.join('\n'), bib: { text: '', warnings: [], proposedKeys: {} as Record<Id, string> } };
    }
    if (output === 'other') {
      // Keys travel as stored; papers without one are reported, not given a key here (only .bib proposes keys).
      const tagName = (id: string) => snap.tags.find((t) => t.id === id)?.name;
      const warnings = works.flatMap((w) => [
        ...(w.metadataReview ? [{ workId: w.id, key: w.citationKey || '(no key)', message: `The details of “${w.title.slice(0, 60)}” have not been checked (${w.metadataReview === 'file-name' ? 'title from the file name' : 'read from the PDF'}). Check them in the paper’s details.` }] : []),
        ...(!w.citationKey && other !== 'markdown' ? [{ workId: w.id, key: '(no key)', message: `“${w.title.slice(0, 60)}” has no citation key; it is exported without one. A .bib export proposes one.` }] : []),
      ]);
      return { text: OTHER[other].write(works.map((w) => toBibRecord(w, tagName))), bib: { text: '', warnings, proposedKeys: {} as Record<Id, string> } };
    }
    const t = exportTex(works, form, dialect, taken);
    return { text: t.tex, bib: t.bib };
  }, [works, output, dialect, form, other, snap.tags, snap.works, reportTitle, taken]);

  const proposed = Object.keys(result.bib.proposedKeys).length;
  /** A key that left for a document must mean the same paper the next time (U-31, U-37). */
  const keep = async () => { wasCited(core); if (proposed) await core.persistProposedKeys(result.bib.proposedKeys); };
  const fileName = output === 'report' ? (printer ? 'researchbase-report.pdf' : 'researchbase-report.html') : output === 'zip' ? 'researchbase-export.zip' : output === 'bib' ? 'references.bib' : output === 'other' ? OTHER[other].file : form === 'document' ? 'main.tex' : 'citations.tex';
  const archiveFiles = useMemo(() => filesHere(snap, works), [works, snap]);
  const archiveMb = megabytes(archiveFiles);
  const saveReport = async () => {
    const html = reportHtml({ title: reportTitle, works, tagName: (id) => snap.tags.find((t) => t.id === id)?.name, includeAbstracts: abstracts, now: new Date() });
    if (!printer) {
      saveTextFile(fileName, html, 'text/html');
      setStatus(`${fileName} was handed to the save dialog.`);
      return;
    }
    setBuilding(true);
    setStatus('Making the PDF…');
    try {
      const pdf = await printer.printPdf(html);
      if (!pdf) { setStatus('The PDF could not be made. Try again, or export fewer papers.'); return; }
      saveBytes(fileName, [pdf], 'application/pdf');
      setStatus(`${fileName} was handed to the save dialog.`);
    } finally {
      setBuilding(false);
    }
  };
  const save = async () => {
    setBuilding(true);
    await saveArchive(core, { works, files: archiveFiles, tags: snap.tags, fileName, ...(mine && isRemote(core) ? { written: () => core.writtenRecords(works.map((w) => w.id)) } : {}), say: setStatus, tooLarge: 'Export fewer papers at a time.' });
    setBuilding(false);
  };
  const mime = output === 'report' ? 'text/html' : output === 'zip' ? 'application/zip' : output === 'bib' ? 'application/x-bibtex' : output === 'other' ? OTHER[other].mime : 'application/x-tex';
  const missingCount = workIds.length - works.length;
  // The check before citing (Run 4 W1.8): placeholders, missing authors, year or venue, unchecked details. Only papers one
  // may edit are offered a fix; the list never blocks the export.
  const check = useMemo(() => citationCheck(works), [works]);
  const [fixing, setFixing] = useState<Id[] | null>(null);
  const [showAll, setShowAll] = useState(false);

  return (
    <Dialog
      title={title ?? `Export ${works.length} paper${works.length === 1 ? '' : 's'}`}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="muted small grow" aria-live="polite">
            {status}
          </span>
          {output !== 'zip' && output !== 'report' && (
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const copied = await copyText(result.text);
                if (copied) await keep();
                setStatus(copied ? 'Copied to the clipboard.' : 'The clipboard is not available here; use Save file.');
              }}
            >
              <Copy size={14} aria-hidden /> Copy
            </button>
          )}
          {output === 'tex' && form === 'document' && (
            <button type="button" className="btn" onClick={() => { saveTextFile('references.bib', result.bib.text, 'application/x-bibtex'); void keep(); }}>
              <Download size={14} aria-hidden /> Save references.bib
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={building}
            onClick={() => {
              if (output === 'zip') {
                void save();
                return;
              }
              if (output === 'report') {
                void saveReport();
                return;
              }
              saveTextFile(fileName, result.text, mime);
              void keep();
              // Where the file went (or whether it was saved) is reported by the save dialog, not assumed (review M1-02).
              setStatus(`${fileName} was handed to the save dialog.`);
            }}
          >
            <Download size={14} aria-hidden /> Save {fileName}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="row-wrap">
          <Segmented<Output>
            label="Output"
            value={output}
            onChange={setOutput}
            options={[
              { value: 'bib', label: 'Bibliography (.bib)' },
              { value: 'tex', label: 'TeX citations' },
              { value: 'other', label: 'Other format' },
              { value: 'zip', label: 'Portable archive (ZIP)' },
              { value: 'report', label: printer ? 'PDF report' : 'Report (HTML)' },
            ]}
          />
          {output === 'report' && (
            <>
              <label className="row small">
                Title <input className="input" aria-label="Report title" value={reportTitle} maxLength={200} onChange={(e) => setReportTitle(e.target.value)} />
              </label>
              <label className="row small">
                <input type="checkbox" checked={abstracts} onChange={(e) => setAbstracts(e.target.checked)} /> Include abstracts
              </label>
            </>
          )}
          {output === 'zip' && isRemote(core) && (
            <label className="row small">
              <input type="checkbox" checked={mine} disabled={building} onChange={(e) => setMine(e.target.checked)} /> Include my private notes and reading progress
            </label>
          )}
          {output === 'other' && (
            <select className="select" aria-label="Format" value={other} onChange={(e) => setOther(e.target.value as InterchangeFormat)}>
              {(Object.keys(OTHER) as InterchangeFormat[]).map((k) => (
                <option key={k} value={k}>{OTHER[k].label}</option>
              ))}
            </select>
          )}
          {(output === 'bib' || output === 'tex') && <Segmented<Dialect>
            label="Dialect"
            value={dialect}
            onChange={setDialect}
            options={[
              { value: 'bibtex', label: 'BibTeX', title: 'Classic BibTeX: accents written as TeX commands' },
              { value: 'biblatex', label: 'BibLaTeX', title: 'BibLaTeX/Biber: UTF-8 kept, pubstate for unpublished work' },
            ]}
          />}
          {output === 'tex' && (
            <Segmented<TexForm>
              label="TeX form"
              value={form}
              onChange={setForm}
              options={[
                { value: 'combined', label: 'Combined \\cite' },
                { value: 'separate', label: 'Separate \\cite' },
                { value: 'document', label: 'Compilable document' },
              ]}
            />
          )}
        </div>
        <div className="callout callout-info small">
          <Info size={14} aria-hidden />
          <span>
            {output === 'report'
              ? `A list of the selected papers with their authors, details, publication status, identifiers and tags${abstracts ? ', and abstracts' : ''}, ${printer ? 'printed to PDF on this computer' : 'as a web page to print'}. Notes and annotations are not included.`
              : output === 'zip'
              ? `Every format ResearchBase writes (BibLaTeX, RIS, CSL-JSON, CSV, Markdown and ResearchBase JSON), a manifest with each file’s SHA-256, and the PDFs on this computer, ${archiveFiles.length} file${archiveFiles.length === 1 ? '' : 's'} (${archiveMb < 1 ? 'under 1' : Math.round(archiveMb)} MB). ${mine ? 'Your notes, annotations with their quotations and reading progress go with them, as text and as JSON.' : 'Notes, annotations and reading progress are not included.'}`
              : output === 'other'
              ? `${FORMAT_NOTES[other]} Publication status is kept.`
              : 'Keys are stable: changing the selection or its order never changes a key. Collisions are resolved in this export only and reported below. Publication status is kept (preprints and unpublished work are marked as such).'}
          </span>
        </div>
        {missingCount > 0 && (
          <div className="callout callout-warn small">
            <AlertTriangle size={14} aria-hidden /> {missingCount} selected item{missingCount > 1 ? 's are' : ' is'} not available to you and was left out.
          </div>
        )}
        {fixing && <CheckDetailsDialog workIds={fixing} onClose={() => setFixing(null)} />}
        {check.length > 0 && output !== 'zip' && (
          <div className="callout callout-warn" role="region" aria-label="Citation check">
            <AlertTriangle size={14} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
            <div className="grow">
              <strong className="small">Before you cite: {check.length === 1 ? '1 entry needs' : `${check.length} entries need`} a look</strong>
              <ul className="warn-list" data-testid="citation-check">
                {(showAll ? check : check.slice(0, 8)).map((c) => {
                  const w = works.find((x) => x.id === c.workId)!;
                  return (
                    <li key={c.workId}>
                      <span>{w.title ? `“${w.title.slice(0, 70)}”` : 'An entry without a title'}: {c.problems.map((p) => p.message).join(' ')}</span>{' '}
                      <button type="button" className="btn btn-sm" aria-label={`Fix ${w.title || 'this entry'}`} onClick={() => setFixing([c.workId])}>Fix…</button>
                    </li>
                  );
                })}
              </ul>
              <div className="row-wrap">
                {check.length > 8 && <button type="button" className="btn btn-sm" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show fewer' : `Show all ${check.length}`}</button>}
                {check.length > 1 && <button type="button" className="btn btn-sm" onClick={() => setFixing(check.map((c) => c.workId))}>Fix them in a table…</button>}
                <span className="small muted">You can still export as it is.</span>
              </div>
            </div>
          </div>
        )}
        <pre className="code export-preview" aria-label="Export preview" tabIndex={0} data-testid="export-preview">
          {result.text || '% Nothing selected'}
        </pre>
        {result.bib.warnings.length > 0 && (
          <div className="callout callout-warn" role="region" aria-label="Export warnings">
            <AlertTriangle size={14} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
            <div className="grow">
              <strong className="small">
                {result.bib.warnings.length} warning{result.bib.warnings.length > 1 ? 's' : ''}
              </strong>
              <ul className="warn-list">
                {result.bib.warnings.map((w, i) => (
                  <li key={i}>
                    <code>{w.key}</code>: {w.message}
                  </li>
                ))}
              </ul>
              {proposed > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    await core.persistProposedKeys(result.bib.proposedKeys);
                    setStatus(`Stored ${proposed} proposed key${proposed > 1 ? 's' : ''}; future exports use ${proposed > 1 ? 'them' : 'it'}.`);
                  }}
                >
                  Keep {proposed} proposed key{proposed > 1 ? 's' : ''}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
