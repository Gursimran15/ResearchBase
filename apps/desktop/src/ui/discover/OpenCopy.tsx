import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink } from 'lucide-react';
import type { FoundView, WorkView } from '@researchbase/domain/client';
import type { RemoteCore } from '../../remote/remoteCore';
import { paperMarks } from '@researchbase/domain/groupLibrary';
import { Dialog } from '../components/Dialog';

/**
 * The PDF of a paper that was found (REQ-LIB-07): offered where a service names one under an open licence, for a paper of the
 * library that has none. The reader sees the address before anything is asked of it.
 */
export function OpenCopy({ core, searchId, f, works }: { core: RemoteCore; searchId: string; f: FoundView; works: readonly WorkView[] }) {
  const [open, setOpen] = useState(false);
  const pdf = f.copy?.pdf;
  if (!pdf) return null;
  const same = f.library.filter((l) => l.reason === 'doi' || l.reason === 'arxiv').flatMap((l) => works.find((w) => w.work.id === l.workId) ?? []);
  const mine = same.find((w) => paperMarks(w.work).some((m) => pdf.of.includes(m)));
  if (!mine) return f.library.length ? null : <span className="muted">Its PDF can be fetched once the paper is in your library.</span>;
  if (mine.versions.some((v) => v.version.kind === 'pdf')) return null;
  return (
    <>
      <button type="button" className="link-btn" aria-label={`Get the PDF of “${f.title}”…`} onClick={() => setOpen(true)}>Get the PDF… <Download size={11} aria-hidden /></button>
      {open && <CopyDialog title={mine.work.title} licence={f.copy!.licence ?? ''} pdf={pdf} get={() => core.getCopy(searchId, f.id, mine.work.id, pdf.url)} stop={() => core.stopCopy()} onClose={() => setOpen(false)} />}
    </>
  );
}

const WHICH = {
  submitted: 'It is the version the authors submitted, before review. It can differ from the published one.',
  accepted: 'It is the version that was accepted after review. Its pages can differ from the published one.',
  published: 'It is the published version.',
  unknown: 'Which version of the paper it is, is not known. It can differ from the published one.',
} as const;

function CopyDialog({ title, licence, pdf, get, stop, onClose }: { title: string; licence: string; pdf: NonNullable<NonNullable<FoundView['copy']>['pdf']>; get: () => Promise<unknown>; stop: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const { host } = new URL(pdf.url);
  // Taken off the screen in any way, also with its tab, it is stopped: nothing comes that nobody sees coming (review M42-07).
  const running = useRef(false);
  useEffect(() => () => { if (running.current) stop(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const fetchIt = () => {
    running.current = true;
    setBusy(true);
    setProblem('');
    get().finally(() => { running.current = false; }).then(onClose, (e: unknown) => { setProblem(e instanceof Error ? e.message : 'The PDF could not be fetched.'); setBusy(false); });
  };
  return (
    <Dialog
      title="Fetch this PDF?"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={busy ? stop : onClose}>{busy ? 'Stop' : problem ? 'Close' : 'Do not fetch'}</button>
          <button type="button" className="btn btn-primary" data-autofocus disabled={busy} onClick={fetchIt}>{busy ? 'Fetching…' : problem ? 'Try again' : `Fetch from ${host}`}</button>
        </>
      }
    >
      <div className="stack">
        <p>“{title}”, from this address:</p>
        <p className="small mono" style={{ overflowWrap: 'anywhere' }}>{pdf.url}</p>
        <p>{WHICH[pdf.version ?? 'unknown']}</p>
        <p>{pdf.by} says that this copy may be kept by anyone, under the licence {licence}. ResearchBase does not check this.</p>
        <p className="small muted">{host} sees your internet address and which file is asked for, as with any download. Nothing of your library goes with it. The file is then added to the paper like one of your own.</p>
        {problem && <div className="callout callout-warn small" role="alert" style={{ display: 'block' }}>{problem} <a href={pdf.url} rel="noreferrer">Open it in your browser <ExternalLink size={11} aria-hidden /></a></div>}
      </div>
    </Dialog>
  );
}
