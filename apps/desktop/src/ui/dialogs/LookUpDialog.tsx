import { useEffect, useState } from 'react';
import type { CompletionPreview } from '@researchbase/domain/library/complete';
import { isPublic } from '@researchbase/domain/ai/privacy';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { Dialog } from '../components/Dialog';
import { useSnap } from '../core';
import { plural } from '../format';

const HOST = { Crossref: 'api.crossref.org', OpenAlex: 'api.openalex.org', arXiv: 'export.arxiv.org', 'doi.org': 'doi.org' } as const;

/**
 * What would be sent to complete these papers, before anything is (REQ-LIB-11, D-108): identifiers, which are public, and
 * titles, which can give away unpublished work and are ticked only where a person said that the paper is public.
 */
export function LookUpDialog({ core, workIds, titles, onStart, onClose }: {
  core: Pick<RemoteCore, 'previewCompletion' | 'startCompletion'>; workIds: Id[]; /** By title, also where there is an identifier. */ titles: boolean; onStart: () => void; onClose: () => void;
}) {
  const snap = useSnap();
  const [view, setView] = useState<CompletionPreview | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<Id>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    core.previewCompletion(workIds, titles).then((v) => { if (live) { setView(v); setTicked(new Set(v.asks.filter((a) => a.ticked).map((a) => a.workId))); } }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'The list could not be made.'); });
    return () => { live = false; };
    // The papers it was opened for.
  }, [core]);

  const tick = (ids: readonly Id[], on: boolean) => setTicked((t) => { const n = new Set(t); for (const id of ids) if (on) n.add(id); else n.delete(id); return n; });
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await core.startCompletion(view!.id, [...ticked]);
      onStart();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The lookup could not be started.');
      setBusy(false);
    }
  };
  const ids = view?.asks.filter((a) => a.how !== 'title') ?? [];
  const named = view?.asks.filter((a) => a.how === 'title') ?? [];
  const unsaid = named.filter((a) => { const w = snap.works.find((x) => x.work.id === a.workId)?.work; return !w || !isPublic(w); });
  const rows = (asks: CompletionPreview['asks'], label: string) => (
    <ul className="small" aria-label={label} style={{ maxHeight: 220, overflow: 'auto', margin: '4px 0', padding: 0, listStyle: 'none' }}>
      {asks.map((a) => (
        <li key={a.workId}>
          <label className="check"><input type="checkbox" checked={ticked.has(a.workId)} onChange={(e) => tick([a.workId], e.target.checked)} /> <span>{a.title}{a.how !== 'title' && <span className="muted mono"> {a.value}</span>}</span></label>
        </li>
      ))}
    </ul>
  );
  return (
    <Dialog
      title="Look up details online"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="small grow" role="status">{view ? 'What is found is offered in the table. Nothing is replaced before you save it.' : error ? '' : 'Making the list…'}</span>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" data-why="label" disabled={!ticked.size || busy || !view} onClick={() => void start()}>{ticked.size ? `Look up ${plural(ticked.size, 'paper')}` : 'Tick what may be sent'}</button>
        </>
      }
    >
      {error && <p className="callout callout-warn small" role="alert">{error}</p>}
      {ids.length > 0 && (
        <section aria-label="By identifier">
          <h3 className="h4">{plural(ids.length, 'paper')} by DOI or arXiv identifier</h3>
          <p className="small" style={{ margin: 0 }}>Only the identifier is sent, to {[...new Set(ids.flatMap((a) => a.to))].filter((s) => s !== 'doi.org').map((s) => `${s} (${HOST[s]})`).join(' and ')}{ids.some((a) => a.to.includes('doi.org')) ? '; a DOI that Crossref does not know goes on to doi.org, which says only whether it is registered' : ''}.</p>
          {rows(ids, 'Identifiers to send')}
        </section>
      )}
      {named.length > 0 && (
        <section aria-label="By title">
          <h3 className="h4">{plural(named.length, 'paper')} by title</h3>
          <p className="small" style={{ margin: 0 }}>
            The title is sent to {named[0]!.to.map((s, i) => `${i ? 'and, where that finds nothing sure, to ' : ''}${s} (${HOST[s]})`).join(' ')}.
            {unsaid.length > 0 && <> <strong>A title can give away unpublished work.</strong> Nobody has confirmed yet that {unsaid.length === named.length ? 'these papers are' : `${unsaid.length} of them are`} public, so they are not ticked. Tick only what others may know of.</>}
          </p>
          {unsaid.length > 1 && <button type="button" className="btn btn-sm" style={{ marginTop: 4 }} onClick={() => tick(named.map((a) => a.workId), !named.every((a) => ticked.has(a.workId)))}>{named.every((a) => ticked.has(a.workId)) ? 'Untick all titles' : `Tick all ${named.length}: others may know of them`}</button>}
          {rows(named, 'Titles to send')}
        </section>
      )}
      {view && view.withheld.length > 0 && (
        <section aria-label="Not sent">
          <h3 className="h4">{plural(view.withheld.length, 'paper')} not sent</h3>
          <ul className="small" style={{ maxHeight: 140, overflow: 'auto' }}>{view.withheld.map((w) => <li key={w.workId}>{w.title} <span className="muted">({w.why})</span></li>)}</ul>
        </section>
      )}
    </Dialog>
  );
}
