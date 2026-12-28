import { useRef, useState, type DragEvent } from 'react';
import { WhyNot } from '../components/WhyNot';
import { FileUp, FolderOpen, Info } from 'lucide-react';
import type { ImportPreviewItem } from '@researchbase/domain/client';
import { useCore, useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { Pill } from '../components/bits';
import { DestinationPicker, destinationLabel, isGroupDestination, type Destination } from './common';
import { isRemote, type RemoteCore } from '../../remote/remoteCore';
import './dialogs.css';

/** Confidence, duplicate, editable title/key and per-row decision (REQ-LIB-04/05). */
export function PreviewTable({ items, onChange, workTitle }: { items: ImportPreviewItem[]; onChange: (items: ImportPreviewItem[]) => void; workTitle: (id: string) => string }) {
  const set = (id: string, patch: Partial<ImportPreviewItem>) => onChange(items.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  return (
    <div className="table-wrap" style={{ maxHeight: 340 }}>
      <table className="table preview-table">
        <thead>
          <tr>
            <th>Title (check and correct)</th>
            <th>Authors</th>
            <th>Year</th>
            <th>Citation key</th>
            <th>Confidence</th>
            <th>File</th>
            <th>Decision</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.id}>
              <td style={{ minWidth: 240 }}>
                <input className="input" aria-label={`Title of ${it.title}`} value={it.title} onChange={(e) => set(it.id, { title: e.target.value })} />
                {it.duplicateOf && (
                  <div className="small" style={{ color: 'var(--warn)', whiteSpace: 'normal' }}>
                    Duplicate of “{workTitle(it.duplicateOf).slice(0, 70)}”
                  </div>
                )}
                {it.keyNote && (
                  <div className="small muted" style={{ whiteSpace: 'normal' }}>
                    {it.keyNote}
                  </div>
                )}
              </td>
              <td className="truncate" style={{ maxWidth: 140 }} title={it.authors}>
                {it.authors}
              </td>
              <td>{it.year}</td>
              <td>
                <input className="input mono" style={{ width: 170 }} aria-label={`Citation key of ${it.title}`} value={it.citationKey} onChange={(e) => set(it.id, { citationKey: e.target.value.replace(/\s/g, '') })} />
              </td>
              <td>
                <span className="conf" title="How sure the metadata extraction is">
                  <span className={`conf-bar ${it.confidence < 0.7 ? 'is-low' : ''}`}>
                    <span style={{ width: `${Math.round(it.confidence * 100)}%` }} />
                  </span>
                  {Math.round(it.confidence * 100)}%{it.confidence < 0.7 ? ' · check' : ''}
                </span>
              </td>
              <td>{it.hasPdf ? <Pill tone="ok">PDF</Pill> : <Pill tone="muted">No file</Pill>}</td>
              <td>
                <select className="select" aria-label={`Decision for ${it.title}`} value={it.decision} onChange={(e) => set(it.id, { decision: e.target.value as ImportPreviewItem['decision'] })} style={{ height: 24 }}>
                  <option value="import">Import</option>
                  <option value="skip">Skip</option>
                  {it.duplicateOf && <option value="merge">Merge into existing</option>}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Sample names of the demonstration's synthetic papers; compiled out of production builds.
const SAMPLE_FILES = __RB_DEMO__ ? ['lattice-learning-admission-policies.pdf', 'Second_hit_caching_revisited.pdf', 'tail-latency-edge-replicas-2024.pdf', 'scan.0042.pdf'] : [];
const SAMPLE_FOLDER = __RB_DEMO__ ? ['Reading/2025/adaptive-ttl-for-video-segments.pdf', 'Reading/2025/batch-admission-sketches.pdf', 'Reading/old/hashing-with-bounded-loads.pdf', 'Reading/old/unlabelled_scan_17.pdf'] : [];

/** Import PDFs or a folder (REQ-LIB-01). File contents are never read in the prototype: names only. */
export function ImportDialog({ mode, onClose }: { mode: 'files' | 'folder'; onClose: () => void }) {
  const core = useCore();
  return isRemote(core) ? <DesktopImportDialog core={core} mode={mode} onClose={onClose} /> : <DemoImportDialog mode={mode} onClose={onClose} />;
}

/** A file's path relative to the chosen folder, or its name when chosen alone. */
const relPath = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;

/** Collects PDF files from a chooser or a drop, with their folder paths relative to the chosen folder. */
function pdfFiles(list: FileList | File[], mode: 'files' | 'folder', subfolders: boolean): File[] {
  return [...list]
    .filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf')
    .filter((f) => {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      return mode === 'files' || subfolders || rel.split('/').length <= 2;
    });
}

/**
 * Import in the desktop application (REQ-LIB-01): the chosen PDFs are read in this window and their bytes handed to
 * the core, which verifies, stores by SHA-256 and records them. No path leaves this window; nothing is uploaded.
 */
function DesktopImportDialog({ core, mode, onClose }: { core: RemoteCore; mode: 'files' | 'folder'; onClose: () => void }) {
  const snap = useSnap();
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const [subfolders, setSubfolders] = useState(true);
  const [dest, setDest] = useState<Destination>({ projectId: null, collectionId: null });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; name: string } | null>(null);
  const cancelRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // The files are copied out of the FileList now: the input is cleared right after, which empties a FileList that a
  // state update read later would find (a second choice of files then added nothing).
  const add = (list: FileList | File[]) => {
    const picked = pdfFiles(list, mode, subfolders);
    // A file chosen again is listed once; files of one name in different subfolders are different files (review M13-10).
    // A choice of files gives no folder, so the time a file was last changed tells two files of one name and size
    // apart (review M14-10). Two different files alike in all three are listed once; identical bytes would be one
    // paper anyway, since the core recognises duplicates by their content.
    const same = (p: File, f: File) => relPath(p) === relPath(f) && p.size === f.size && p.lastModified === f.lastModified;
    setFiles((prev) => [...prev, ...picked.filter((f) => !prev.some((p) => same(p, f)))]);
  };
  const sizeMb = files.reduce((n, f) => n + f.size, 0) / 1048576;
  return (
    <Dialog
      title={mode === 'files' ? 'Import PDFs' : 'Import a folder'}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <span className="muted small grow">Destination: {destinationLabel(snap, dest)} · stays on this computer</span>
          <button type="button" className="btn" onClick={() => { if (busy) cancelRef.current = true; else onClose(); }}>{done ? 'Close' : busy ? 'Stop after this file' : 'Cancel'}</button>
          {!done && (
            <><WhyNot when={!busy && files.length === 0} id="why-importdialog-138">{'Choose a file first.'}</WhyNot>
            <button
              type="button"
              className="btn btn-primary"
              aria-describedby={(!busy && files.length === 0) ? 'why-importdialog-138' : undefined} disabled={busy || files.length === 0}
              onClick={async () => {
                setBusy(true);
                cancelRef.current = false;
                const r = await core.importPdfs(
                  files.map((f) => ({ name: f.name, size: f.size, slice: (start: number, end: number) => f.slice(start, end).arrayBuffer() })),
                  dest,
                  { onFile: (n, total, name) => setProgress({ done: n, total, name }), cancelled: () => cancelRef.current },
                );
                setBusy(false);
                setProgress(null);
                setDone(`${r.imported.length} imported, ${r.duplicates.length} already in your library${r.failed.length ? `, ${r.failed.length} refused` : ''}${r.cancelled ? `, ${r.cancelled} not imported` : ''}.`);
                if (!r.failed.length && !r.cancelled) onClose();
              }}
            >
              {busy ? 'Importing…' : `Import ${files.length}`}
            </button></>
          )}
        </>
      }
    >
      <div className="stack">
        <div
          className={`dropzone ${over ? 'is-over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e: DragEvent) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
        >
          {mode === 'files' ? <FileUp size={28} aria-hidden /> : <FolderOpen size={28} aria-hidden />}
          <strong>{mode === 'files' ? 'Drop PDF files here' : 'Drop a folder here'}</strong>
          <button type="button" className="btn" style={{ marginTop: 6 }} onClick={() => inputRef.current?.click()}>
            Choose {mode === 'files' ? 'files' : 'folder'}…
          </button>
          <input
            ref={inputRef}
            type="file"
            accept=".pdf,application/pdf"
            multiple
            hidden
            data-testid="import-input"
            {...(mode === 'folder' ? ({ webkitdirectory: '' } as Record<string, string>) : {})}
            onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ''; }}
          />
        </div>
        {mode === 'folder' && (
          <label className="check">
            <input type="checkbox" checked={subfolders} onChange={(e) => setSubfolders(e.target.checked)} /> Include subfolders
          </label>
        )}
        {files.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <div className="row">
              <span className="small">{files.length} PDF{files.length === 1 ? '' : 's'} · {sizeMb.toFixed(1)} MB</span>
              <span className="spacer" />
              <label className="row small" htmlFor="imp-dest">Destination</label>
              <DestinationPicker id="imp-dest" snap={snap} value={dest} onChange={setDest} />
            </div>
            <ul className="small" style={{ maxHeight: 200, overflow: 'auto', margin: 0 }} aria-label="Files to import">
              {files.map((f) => <li key={`${relPath(f)}-${f.size}-${f.lastModified}`}>{relPath(f)}</li>)}
            </ul>
          </div>
        )}
        {progress && (
          <div className="stack" style={{ gap: 2 }} role="status">
            <progress max={progress.total} value={progress.done} aria-label="Import progress" style={{ width: '100%' }} />
            <span className="small muted">{progress.done} of {progress.total}{progress.name ? ` · ${progress.name}` : ''}</span>
          </div>
        )}
        {done && <div className="callout callout-warn small" role="status">{done}</div>}
        <div className="callout small">
          <Info size={14} aria-hidden />
          <span>Files are checked, stored once by content and kept on this computer. The text of each PDF is read in a separate process for search and reading. Each paper is marked for checking: its title, authors, year and the rest are read from the PDF where that is clear, otherwise the title is the file name. What is unclear stays empty. The Library then offers to check all of them in one table.</span>
        </div>
      </div>
    </Dialog>
  );
}

function DemoImportDialog({ mode, onClose }: { mode: 'files' | 'folder'; onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const [items, setItems] = useState<ImportPreviewItem[] | null>(null);
  const [over, setOver] = useState(false);
  const [subfolders, setSubfolders] = useState(true);
  const [dest, setDest] = useState<Destination>({ projectId: null, collectionId: null });
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const preview = (names: string[]) => {
    const pdfs = names.filter((n) => /\.pdf$/i.test(n)).filter((n) => mode === 'files' || subfolders || n.split('/').length <= 2);
    setItems(core.previewImport({ kind: 'files', names: pdfs.map((n) => n.split('/').pop()!) }));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    preview([...e.dataTransfer.files].map((f) => f.name));
  };
  const workTitle = (id: string) => snap.works.find((w) => w.work.id === id)?.work.title ?? 'existing paper';
  const count = items?.filter((i) => i.decision !== 'skip').length ?? 0;

  return (
    <Dialog
      title={mode === 'files' ? 'Import PDFs' : 'Import a folder'}
      onClose={onClose}
      size="xl"
      footer={
        items ? (
          <>
            <span className="muted small grow">
              Destination: {destinationLabel(snap, dest)}
              {isGroupDestination(snap, dest) ? ' · metadata is shared; files stay on this computer until you share them' : ' · stays on this computer'}
            </span>
            <button type="button" className="btn" onClick={() => setItems(null)}>
              Back
            </button>
            <WhyNot when={!busy && count === 0} id="why-importdialog-256">{'Nothing to import: every entry is in your library already or set to skip.'}</WhyNot>
            <button
              type="button"
              className="btn btn-primary"
              aria-describedby={(!busy && count === 0) ? 'why-importdialog-256' : undefined} disabled={busy || count === 0}
              onClick={async () => {
                setBusy(true);
                await core.commitImport(items, dest, mode === 'files' ? 'pdf' : 'folder');
                setBusy(false);
                onClose();
              }}
            >
              Import {count}
            </button>
          </>
        ) : undefined
      }
    >
      {!items ? (
        <div className="stack">
          <div
            className={`dropzone ${over ? 'is-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
          >
            {mode === 'files' ? <FileUp size={28} aria-hidden /> : <FolderOpen size={28} aria-hidden />}
            <strong>{mode === 'files' ? 'Drop PDF files here' : 'Drop a folder here'}</strong>
            <span className="small">Nothing is stored until you review the details below.</span>
            <div className="row" style={{ marginTop: 6 }}>
              <button type="button" className="btn" onClick={() => inputRef.current?.click()}>
                Choose {mode === 'files' ? 'files' : 'folder'}…
              </button>
              <button type="button" className="btn btn-primary" onClick={() => preview(mode === 'files' ? SAMPLE_FILES : SAMPLE_FOLDER)}>
                Use sample {mode === 'files' ? 'files' : 'folder'}
              </button>
            </div>
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              hidden
              {...(mode === 'folder' ? ({ webkitdirectory: '' } as Record<string, string>) : {})}
              onChange={(e) => preview([...(e.target.files ?? [])].map((f) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name))}
            />
          </div>
          {mode === 'folder' && (
            <label className="check">
              <input type="checkbox" checked={subfolders} onChange={(e) => setSubfolders(e.target.checked)} /> Include subfolders
            </label>
          )}
          <div className="callout small">
            <Info size={14} aria-hidden />
            <span>Prototype: only file names are read, to simulate metadata extraction. In the application, PDFs are parsed on this computer and never uploaded during import.</span>
          </div>
        </div>
      ) : (
        <div className="stack">
          <div className="row">
            <span className="small">
              {items.length} file{items.length === 1 ? '' : 's'} found · {items.filter((i) => i.duplicateOf).length} possible duplicate{items.filter((i) => i.duplicateOf).length === 1 ? '' : 's'} · {items.filter((i) => i.confidence < 0.7).length} need checking
            </span>
            <span className="spacer" />
            <label className="row small" htmlFor="imp-dest">
              Destination
            </label>
            <DestinationPicker id="imp-dest" snap={snap} value={dest} onChange={setDest} />
          </div>
          <PreviewTable items={items} onChange={setItems} workTitle={workTitle} />
        </div>
      )}
    </Dialog>
  );
}
