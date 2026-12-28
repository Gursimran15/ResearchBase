import { useState } from 'react';
import { Download } from 'lucide-react';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { plural } from '../format';
import { ARCHIVE_MAX_MB, filesHere, inParts, megabytes, saveLibrary } from './saveArchive';

/**
 * The whole personal library in documented formats (REQ-GEN-10): what another program or a person can read without
 * ResearchBase. A backup is for coming back to ResearchBase; this is for leaving it, or for keeping a readable copy.
 */
export function ExportEverythingDialog({ core, onClose }: { core: RemoteCore; onClose: () => void }) {
  const snap = useSnap();
  const works = snap.works.map((w) => w.work);
  const files = filesHere(snap, works);
  const mb = megabytes(files);
  const [pdfs, setPdfs] = useState(true);
  const further = pdfs && mb > ARCHIVE_MAX_MB ? inParts(files).length : 0;
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    await saveLibrary(core, { works, files: pdfs ? files : null, tags: snap.tags, written: () => core.writtenRecords(null), say: setStatus });
    setBusy(false);
  };
  return (
    <Dialog
      title="Export everything"
      onClose={onClose}
      footer={
        <>
          <span className="muted small grow" role="status">{status}</span>
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}><Download size={14} aria-hidden /> Save researchbase-library.zip</button>
        </>
      }
    >
      <div className="stack">
        <p>One ZIP archive that can be read without ResearchBase:</p>
        <ul>
          <li>{plural(works.length, 'paper')}, as BibLaTeX, RIS, CSL-JSON, CSV, Markdown and JSON;</li>
          <li>your notes and annotations with their quotations, as a text file for each paper;</li>
          <li>your pages, ideas and open problems as Markdown, and your projects with their folders;</li>
          <li>all of it as one JSON file, with the place of each annotation.</li>
        </ul>
        <label className="row small" style={{ gap: 8 }}>
          <input type="checkbox" checked={pdfs} disabled={busy} onChange={(e) => setPdfs(e.target.checked)} /> Include the PDFs: {plural(files.length, 'file')}, {mb < 1 ? 'under 1' : Math.round(mb)} MB
        </label>
        {further > 0 && <p className="small">One archive holds at most {ARCHIVE_MAX_MB} MB of files, so the PDFs come in {plural(further, 'further archive')}. You are asked where to save each, one after the other.</p>}
        <p className="small muted">The archive is not encrypted and holds your private notes. Of papers shared in your groups it holds only your own words. Papers in Trash and settings are not in it; a backup has them, and only a backup can be restored.</p>
      </div>
    </Dialog>
  );
}
