import { useCallback, useState } from 'react';
import type { AiRequest } from '@researchbase/domain/client';
import { useReader } from './context';

/** Runs a request to AI with its state. Nothing is retried, and what the reader wrote stays where it is. */
export function useGenerate() {
  const r = useReader();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** Only the paper's unconfirmed status was against it (U-24). */
  const [status, setStatus] = useState(false);
  /** What was asked last: its message stands beside its own button. */
  const [last, setLast] = useState<string | null>(null);
  const run = useCallback(
    async (req: AiRequest, tag: string = req.kind) => {
      setBusy(tag);
      setError(null);
      setNote(null);
      setStatus(false);
      setLast(req.kind);
      try {
        const res = await r.send(req);
        // Not sent because the reader did not want it: there is nothing to say.
        if (!res.ok) { setError(res.reason || null); setStatus(!!res.status); }
        else setNote(res.notice ?? (res.fragmentIds.length ? null : 'The model found nothing for this.'));
        return res;
      } finally {
        setBusy(null);
      }
    },
    [r.send],
  );
  return { run, busy, error, note, last, status, setError };
}
