import { useRef, useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import type { Id } from '@researchbase/domain/types';
import { isRemote } from '../../remote/remoteCore';
import { useCore, useSnap } from '../core';
import { MergeDialog } from './MergeDialog';

/**
 * The one way to give a paper its PDF (REQ-LIB-08, U-09). *Import PDFs* would make a second paper of it. When the file
 * already is another paper's, which happens when it was imported before its record, both can be merged (U-32).
 */
export function AddPdf({ workId, primary, onMerged }: { workId: Id; primary?: boolean; onMerged?: (kept: Id) => void }) {
  const core = useCore();
  const snap = useSnap();
  const fileRef = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [said, setSaid] = useState<{ workId: Id; reason: string; other: Id | null } | null>(null);
  const [merging, setMerging] = useState<Id | null>(null);
  // Reads a file from this computer: the application only.
  const remote = isRemote(core) ? core : null;
  const wv = snap.works.find((w) => w.work.id === workId);
  if (!remote || !wv || wv.group) return null;
  const add = async (file: File) => {
    setAdding(file.name);
    setSaid(null);
    try {
      const r = await remote.addVersion(workId, { name: file.name, size: file.size, slice: (start, end) => file.slice(start, end).arrayBuffer() });
      if (!r.ok) setSaid({ workId, reason: r.reason, other: r.otherPaper ?? null });
    } finally {
      setAdding(null);
    }
  };
  const shown = said?.workId === workId ? said : null;
  const other = shown?.other ? snap.works.find((w) => w.work.id === shown.other) : undefined;
  return (
    <div className="add-pdf">
      <div className="row small">
        <button type="button" className={`btn btn-sm ${primary ? 'btn-primary' : ''}`} disabled={adding !== null} onClick={() => fileRef.current?.click()}>
          <FilePlus2 size={13} aria-hidden /> {wv.versions.length === 0 ? 'Add the PDF…' : 'Add a new version…'}
        </button>
        {adding && <span role="status" className="muted">Adding {adding}…</span>}
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          data-testid="version-input"
          aria-label="Choose the PDF to add as a version"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void add(f);
          }}
        />
      </div>
      {shown && (
        <div className="callout callout-warn small" role="alert" style={{ marginTop: 6 }}>
          {shown.reason}
          {other && (
            <>
              {' '}If both are the same paper, make one of them: the PDF, the details and the notes of both are kept.
              <div style={{ marginTop: 6 }}><button type="button" className="btn btn-sm" onClick={() => setMerging(other.work.id)}>Compare and merge…</button></div>
            </>
          )}
        </div>
      )}
      {merging && <MergeDialog a={workId} b={merging} onMerged={(kept) => { setSaid(null); onMerged?.(kept); }} onClose={() => setMerging(null)} />}
    </div>
  );
}
