import { useEffect, useRef, useState } from 'react';
import type { Id } from '@researchbase/domain/types';
import type { PaperPart } from '@researchbase/domain/wiki/portable';
import { isRemote } from '../../remote/remoteCore';
import { useCore, useSnap } from '../core';
import { openablePaper } from '../format';
import { drawPart } from './drawPart';

type Part = PaperPart & { rect: NonNullable<PaperPart['rect']> };

/** A part of a page of a paper, drawn from the paper's file when it comes into view (REQ-WIKI-04). */
export function PartOfPaper({ workId, part, caption, onOpen }: { workId: Id; part: Part; caption: string | null; onOpen?: () => void }) {
  const core = useCore();
  const snap = useSnap();
  const wv = openablePaper(snap, workId);
  const box = useRef<HTMLElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  const [got, setGot] = useState<{ key: string; url?: string; internalOnly?: boolean; why?: string } | null>(null);
  const key = JSON.stringify([workId, part]);
  const version = wv?.versions.find((v) => v.version.id === part.versionId);
  const remote = isRemote(core) ? core : null;
  // Why there is nothing to draw from; the rest shows when it is tried.
  const not = !wv ? 'This paper is not in your library.'
    : !remote ? 'Parts of a page are shown in the application, not in this demonstration.'
      : !version ? 'The version this was taken from is not there any more.'
        : version.version.kind !== 'pdf' || !version.fileAvailable ? 'The file of this version is not on this computer.' : null;

  useEffect(() => {
    if (near || !box.current) return undefined;
    const o = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setNear(true); }, { rootMargin: '300px' });
    o.observe(box.current);
    return () => o.disconnect();
  }, [near]);
  useEffect(() => {
    if (not || !near || !remote || !wv || !version) return undefined;
    let live = true;
    drawPart(remote, wv, version.version.id, part, () => live).then(
      (d) => { if (live && d) setGot({ key, url: d.url, internalOnly: d.internalOnly }); },
      (e: unknown) => { if (live) setGot({ key, why: `This part could not be drawn. ${e instanceof Error ? e.message : ''}`.trim() }); },
    );
    return () => { live = false; };
  }, [key, near, not, remote, version?.version.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const mine = got?.key === key ? got : null;
  const why = not ?? mine?.why ?? null;
  const name = `${caption ? `${caption}. ` : ''}${wv ? `Page ${part.page} of “${wv.work.title}”` : 'Part of a paper'}`;
  return (
    <figure ref={box} className="part-of-paper">
      {mine?.url && !not ? <img src={mine.url} alt={name} {...(mine.internalOnly ? { 'data-internal-reading': '' } : {})} /> : <div className={why ? 'callout callout-warn small' : 'muted small part-wait'} role={why ? undefined : 'status'}>{why ?? 'Drawing this part of the page…'}</div>}
      <figcaption className="small">
        {caption && <>{caption} · </>}
        {wv && onOpen ? <button type="button" className="wikilink" onClick={onOpen}>{wv.work.title}, page {part.page}</button> : wv ? `${wv.work.title}, page ${part.page}` : 'Unavailable paper'}
      </figcaption>
    </figure>
  );
}
