import { useMemo, useState } from 'react';
import { FolderPlus, Network } from 'lucide-react';
import type { Id } from '@researchbase/domain/types';
import { useSnap } from '../core';
import { useNav } from '../nav';
import { Empty } from '../components/bits';
import { GraphPanel } from '../graph/GraphPanel';
import { KeepGraphDialog } from '../dialogs/KeepGraphDialog';
import { plural } from '../format';
import '../graph/graph.css';

/**
 * Every paper of the library as a graph (U-18). A project has its own, of its papers alone. With `papers`, exactly the
 * papers someone chose, and nothing else (Run 4 W8): none is added as a neighbour, and those without any link stand alone.
 */
export function LibraryGraphScreen({ params = {} }: { params?: Record<string, string> }) {
  const snap = useSnap();
  const nav = useNav();
  const [keeping, setKeeping] = useState(false);
  const asked = params.papers;
  const ids = useMemo(() => {
    if (asked === undefined) return snap.works.map((w) => w.work.id);
    const there = new Set(snap.works.map((w) => w.work.id));
    return [...new Set(asked.split(',').filter((id) => there.has(id)))];
  }, [snap.works, asked]);
  const gone = asked === undefined ? 0 : new Set(asked.split(',').filter(Boolean)).size - ids.length;
  const chosen = asked !== undefined;
  return (
    <div className="page" data-testid="graph-screen">
      <div className="page-header">
        <div>
          <h1>{chosen ? 'Graph of these papers' : 'Graph'}</h1>
          <div className="subtitle">
            {chosen
              ? `Exactly the ${plural(ids.length, 'paper')} you chose: what cites what, who wrote both, where they appeared and the words they share. Worked out on this computer; nothing is sent.`
              : 'Who cites whom among your papers, and the links you made. It is worked out on this computer; nothing is sent.'}
          </div>
        </div>
        <span className="spacer" />
        {chosen && (
          <>
            <button type="button" className="btn" disabled={ids.length === 0} onClick={() => setKeeping(true)} title="Keep these papers as a folder of a project; its Graph tab shows them again.">
              <FolderPlus size={14} aria-hidden /> Keep in a project…
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => nav.goArea('graph')}>Whole library</button>
          </>
        )}
        <button type="button" className="btn btn-ghost" onClick={() => nav.goArea('help', { topic: 'graph' })}>How to read it</button>
      </div>
      {gone > 0 && (
        <p className="callout small" role="status" style={{ margin: '0 16px 8px' }}>
          {gone === 1 ? 'One of the chosen papers is' : `${gone} of the chosen papers are`} no longer in your library, so {gone === 1 ? 'it is' : 'they are'} not drawn. Choose again in the Library to draw others.
        </p>
      )}
      <div className="page-body is-flush">
        {ids.length === 0 ? (
          chosen ? (
            <Empty title="None of these papers is in your library" icon={<Network size={26} />} actions={<button type="button" className="btn btn-primary" onClick={() => nav.goArea('library')}>Choose papers in the Library</button>}>
              Select papers in the Library, then choose Graph of these papers.
            </Empty>
          ) : (
            <Empty title="No papers to draw yet" icon={<Network size={26} />} actions={<button type="button" className="btn btn-primary" onClick={() => nav.goArea('library', { dialog: 'import' })}>Import PDFs</button>}>
              With two papers or more you see here how they are connected.
            </Empty>
          )
        ) : <GraphPanel workIds={ids} scope={chosen ? `chosen:${asked}` : ''} scopeLabel={chosen ? 'the chosen papers' : 'Your library'} chosen={chosen} />}
      </div>
      {keeping && <KeepGraphDialog workIds={ids} onClose={() => setKeeping(false)} />}
    </div>
  );
}

/** Where the graph of chosen papers is reached from: the Library's selection bar and right-click menu (Run 4 W8). */
export const graphOf = (ids: readonly Id[]) => ({ papers: ids.join(',') });
