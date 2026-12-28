import { useEffect, useRef, useState } from 'react';
import type { CoreClient, CoreSnapshot } from '@researchbase/domain/client';
import type { PaperLinks, Similar } from '@researchbase/domain/graph/links';
import type { Id } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';

/** No links while they are asked for, or where they could not be read, is not "no links" (ADR 0032): `state` says which it is. */
export type KnownLinks = PaperLinks & { state: 'asking' | 'answered' | 'failed'; why?: string };

const ASKING: KnownLinks = { edges: [], listed: [], state: 'asking' };
/** A change of a paper asks again after a pause: while a person types in its details, nothing is asked. */
const PAUSE = 400;

/** What is known between these papers and the rest of the library, asked again when that can have changed. */
export const usePaperLinks = (workIds: readonly Id[], similar: Similar = 'no'): KnownLinks => usePaperLinksOf(useCore(), useSnap(), workIds, similar);

export function usePaperLinksOf(core: Pick<CoreClient, 'paperLinks'>, snap: CoreSnapshot, workIds: readonly Id[], similar: Similar): KnownLinks {
  const key = workIds.join(' ');
  const [got, setGot] = useState({ key, links: ASKING });
  // A paper's own rule, its project, its reading mode, a merge and Trash all come with its record.
  const [later, setLater] = useState(0);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => setLater((n) => n + 1), PAUSE);
    return () => clearTimeout(t);
  }, [snap.works, snap.mergedPapers]);
  useEffect(() => {
    let live = true;
    const put = (links: KnownLinks) => { if (live) setGot({ key, links }); };
    core.paperLinks(key ? key.split(' ') : [], similar).then((l) => put({ ...l, state: 'answered' }), (e: unknown) => put({ edges: [], listed: [], state: 'failed', why: e instanceof Error ? e.message : String(e) }));
    return () => { live = false; };
  }, [core, key, similar, later, snap.citationsRev, snap.nuggetLinks, snap.aiFragments, snap.settings, snap.projects]);
  return got.key === key ? got.links : ASKING;
}
