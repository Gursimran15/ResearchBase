import { useEffect, useState } from 'react';
import type { ReaderContext, RelatedItem, RelatedPaper } from '@researchbase/domain/library/related';
import { isRemote } from '../../../remote/remoteCore';
import { useNav } from '../../nav';
import { useReader } from '../context';

/** Changes of the library follow each other quickly while one writes: asked again when they pause. */
const PAUSE_MS = 400;

/**
 * What the reader has in their library for the open paper (READ-PRIN-02): asked from the core, and again when papers,
 * notes or reading states change. Null in the demonstration, and until the core answered.
 */
export function useReaderContext(): ReaderContext | null {
  const r = useReader();
  const [context, setContext] = useState<{ of: string; value: ReaderContext } | null>(null);
  const core = isRemote(r.core) ? r.core : null;
  const workId = r.wv.work.id;
  const { versionId } = r;
  const { works, nuggets, nuggetLinks, problems, annotations } = r.snap;
  const asked = context?.of === workId;
  useEffect(() => {
    if (!core) return undefined;
    let left = false;
    const t = setTimeout(() => {
      core.readerContext(workId, versionId).then((value) => { if (!left) setContext({ of: workId, value }); }, () => undefined);
    }, asked ? PAUSE_MS : 0);
    return () => { left = true; clearTimeout(t); };
    // `asked` only sets the pause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [core, workId, versionId, works, nuggets, nuggetLinks, problems, annotations]);
  return asked ? context.value : null;
}

const KIND: Record<RelatedItem['kind'], string> = { nugget: 'Collected', note: 'Note', highlight: 'Marked', 'five-c': 'First pass', rebuild: 'From memory', link: 'Link', problem: 'Open problem' };

function why(p: RelatedPaper): string {
  return [
    p.why.includes('linked') && 'linked by you',
    p.why.includes('cited') && 'named in this paper',
    p.why.includes('tag') && 'same tag',
    p.why.includes('project') && 'same project',
    p.why.includes('words') && `both about: ${p.words.join(', ')}`,
  ].filter(Boolean).join(' · ');
}

/** The papers of the reader's library that have to do with the open one, and what the reader wrote about them. */
export function RelatedInLibrary({ context }: { context: ReaderContext }) {
  const r = useReader();
  const nav = useNav();
  const kept = r.reader.pass1.neighbours;
  const keep = (id: string) => void r.core.updatePass1(r.wv.work.id, { neighbours: kept.includes(id) ? kept.filter((x) => x !== id) : [...kept, id] });
  if (!context.papers.length) return <p className="muted small">Nothing you have read or written about so far is close to this paper. What you write about it will be here for the next one.</p>;
  return (
    <ul className="related-list" aria-label="Related papers you know">
      {context.papers.map((p) => (
        <li key={p.workId}>
          <div className="row" style={{ gap: 6, minWidth: 0 }}>
            <label className="check small">
              <input type="checkbox" checked={kept.includes(p.workId)} onChange={() => keep(p.workId)} aria-label={`Keep ${p.title} as a neighbour`} />
            </label>
            <button type="button" className="link-btn truncate" onClick={() => nav.openPaper(p.workId)} title={p.title}>{p.title}</button>
          </div>
          <div className="small muted">{why(p)}</div>
          {p.items.length > 0 && (
            <details>
              <summary className="small">What you wrote about it ({p.items.length + p.more})</summary>
              <ul className="small">
                {p.items.map((i, k) => (
                  <li key={k}>
                    <span className="muted">{KIND[i.kind]}{i.page ? `, p. ${i.page}` : ''}:</span> {i.text}
                    {i.quote && i.quote !== i.text && <blockquote className="small muted">“{i.quote}”</blockquote>}
                  </li>
                ))}
              </ul>
              {p.more > 0 && <p className="small muted">{p.more} more in the paper’s notes.</p>}
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A term of this paper that the reader marked as known for an earlier one. */
export function KnownBefore({ context, bgId }: { context: ReaderContext | null; bgId: string }) {
  const at = context?.known.find((k) => k.bgId === bgId);
  return at ? <p className="small muted">You marked this as known for “{at.title}”.</p> : null;
}
