import { useEffect, useRef, useState } from 'react';
import type { CoreSnapshot } from '@researchbase/domain/client';
import { useSnap } from '../core';

/** What the core said, or that it has not yet, or could not: none of these looks like "nothing". */
export type Asked<T> = { state: 'asking'; value: null } | { state: 'answered'; value: T } | { state: 'failed'; value: null; why: string };
const PAUSE = 400;
const restsOn = (s: CoreSnapshot) => [s.works, s.mergedPapers, s.citationsRev, s.projects, s.problems, s.nuggetLinks, s.tags, s.settings.pass1Defaults];

/** Asks for papers, and again after a pause when what the answer rests on can have changed. The answer before stays until then. */
export function useAsked<T>(workIds: readonly string[], ask: (workIds: string[]) => Promise<T>): Asked<T> {
  const snap = useSnap();
  const key = workIds.join(' ');
  const [got, setGot] = useState<{ key: string; is: Asked<T> }>({ key, is: { state: 'asking', value: null } });
  const [later, setLater] = useState(0);
  const first = useRef(true);
  const asks = useRef(ask);
  asks.current = ask;
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => setLater((n) => n + 1), PAUSE);
    return () => clearTimeout(t);
  }, restsOn(snap)); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    const put = (is: Asked<T>) => { if (live) setGot({ key, is }); };
    asks.current(key ? key.split(' ') : []).then((value) => put({ state: 'answered', value }), (e: unknown) => put({ state: 'failed', value: null, why: e instanceof Error ? e.message : String(e) }));
    return () => { live = false; };
  }, [key, later]);
  return got.key === key ? got.is : { state: 'asking', value: null };
}
