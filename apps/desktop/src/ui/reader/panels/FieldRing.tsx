import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { DiscoveryView, FoundView, ReferencePlanView } from '@researchbase/domain/client';
import type { RemoteCore } from '../../../remote/remoteCore';
import { ReferencesImport } from '../../dialogs/ReferencesDialog';
import { useAsk } from '../../discover/Online';
import { OpenCopy } from '../../discover/OpenCopy';
import { ringOf, useSearches } from '../../discover/searches';
import { authorsShort } from '../../format';
import { useNav } from '../../nav';
import { useReader } from '../context';

const FEW = 5;
/** The best known of what it cites and of what cites it, as the services count citations. */
export const ringParts = (v: DiscoveryView, workId: string) => {
  const most = (how: 'cited' | 'cites') => v.found.filter((f) => f.to.some((t) => t.workId === workId && t.how === how)).sort((a, b) => (b.citations ?? -1) - (a.citations ?? -1)).slice(0, FEW);
  return { cites: most('cited'), citedBy: most('cites'), authors: v.survey?.authors.slice(0, FEW) ?? [], venues: v.survey?.venues.slice(0, FEW) ?? [] };
};

/** The outer ring (READ-PONE-03): the field around the paper, asked of the services by the reader, each time with what would be sent. */
export function FieldRing({ core }: { core: RemoteCore }) {
  const r = useReader();
  const nav = useNav();
  const id = r.wv.work.id;
  const store = ringOf(core, id);
  const { view, busy, problem: failed, sent } = useSearches(store).around;
  const { ask, asking, problem, busy: preparing } = useAsk(core, store);
  const [plan, setPlan] = useState<ReferencePlanView | null>(null);
  const [said, setSaid] = useState('');
  const kept = r.reader.pass1.neighbours;
  const keep = (wid: string) => void r.core.updatePass1(id, { neighbours: kept.includes(wid) ? kept.filter((x) => x !== wid) : [...kept, wid] });
  if (r.wv.group) return <p className="muted small">This paper belongs to {r.wv.group.name}. Papers of a group are not used for searches outside.</p>;
  const take = (f: FoundView) => core.planDiscovered(view!.searchId, [f.id]).then((p) => { setSaid(''); setPlan(p); }, (e: unknown) => setSaid(e instanceof Error ? e.message : 'This could not be prepared.'));
  const item = (f: FoundView) => {
    const mine = f.library.find((l) => l.reason === 'doi' || l.reason === 'arxiv')?.workId;
    const at = f.doi ? `https://doi.org/${encodeURIComponent(f.doi).replace(/%2F/g, '/')}` : f.arxiv ? `https://arxiv.org/abs/${f.arxiv}` : null;
    return (
      <li key={f.id}>
        {mine && <label className="check small"><input type="checkbox" checked={kept.includes(mine)} onChange={() => keep(mine)} aria-label={`Keep ${f.title} as a neighbour`} /></label>}
        <span className="grow small" style={{ minWidth: 0 }}>
          {mine ? <button type="button" className="link-btn" onClick={() => nav.openPaper(mine)}>{f.title}</button> : f.title}
          <span className="muted"> · {[f.authors.length ? authorsShort(f.authors) : '', f.year ?? '', f.citations === null ? 'citations unknown' : `cited ${f.citations.toLocaleString('en')} ${f.citations === 1 ? 'time' : 'times'}`].filter(Boolean).join(' · ')}</span>
          {mine && <> <OpenCopy core={core} searchId={view!.searchId} f={f} works={r.snap.works} /></>}
          {!mine && <> <button type="button" className="link-btn" aria-label={`Import ${f.title}`} onClick={() => void take(f)}>Import…</button></>}
          {!mine && at && <> <a href={at} rel="noreferrer" aria-label={`Open the page of ${f.title} in your browser`}>Its page <ExternalLink size={11} aria-hidden /></a></>}
        </span>
      </li>
    );
  };
  const p = view && ringParts(view, id);
  const list = (label: string, fs: FoundView[], none: string) => <><div className="small" style={{ fontWeight: 600, marginTop: 6 }}>{label}</div>{fs.length ? <ul className="ring-list" aria-label={label}>{fs.map(item)}</ul> : <p className="muted small">{none}</p>}</>;
  const recurring = (label: string, xs: { id: string; name: string; papers: number }[]) => <div className="small" style={{ marginTop: 6 }}><strong>{label}</strong> {xs.length ? xs.map((x) => `${x.name} (${x.papers})`).join(', ') : <span className="muted">none known to recur</span>}</div>;
  // Only the first answer is looked at: what is the most cited of it need not be that of all.
  const first = (key: string) => { const s = view?.streams.find((x) => x.key === key); return s?.more && s.seen ? `the first ${s.seen} of ` : ''; };
  const trouble = view?.streams.filter((s) => s.problem) ?? [];
  const notes = [...(view?.unknown.map((u) => (/[.!?]$/.test(u.why) ? u.why : `${u.why}.`)) ?? []), ...trouble.map((s) => `${s.label}: ${s.problem}`)];
  return (
    <div>
      {p && (
        <>
          {sent && <p className="muted small" style={{ overflowWrap: 'anywhere' }}>Sent to {sent.to.map((t) => t.name).join(', ')}: <span className="mono">{sent.identifiers.map((i) => i.value).join(', ')}</span>.</p>}
          {list(`Most cited of ${first('reference')}what it cites`, p.cites, 'Nothing is known of what it cites.')}
          {list(`Most cited of ${first('citing')}what cites it`, p.citedBy, 'Nothing is known to cite it.')}
          {recurring('People who recur here:', p.authors)}
          {recurring('Places that recur here:', p.venues)}
          <p className="muted small">As OpenAlex and the other services list it, in the first answers they gave. A paper can be kept as a neighbour once it is in your library.</p>
        </>
      )}
      {notes.map((n, i) => <p key={i} className="small" role="status">{n}</p>)}
      {(failed || problem || said) && <p className="callout callout-warn small" role="alert">{failed || problem || said}</p>}
      <button type="button" className="btn btn-sm" disabled={busy || preparing} onClick={() => ask({ kind: 'around', workIds: [id], relations: ['reference', 'citing'] })}>{busy ? 'Looking up…' : view ? 'Look up the field again' : 'Look up the field around it'}</button>
      {!view && <p className="muted small">Asks the scholarly services by this paper’s DOI or arXiv identifier. Before the first such search you see what is sent; here it is always named.</p>}
      {asking}
      {plan && <ReferencesImport core={core} given={plan} onClose={() => { setPlan(null); void store.see('around'); }} />}
    </div>
  );
}
