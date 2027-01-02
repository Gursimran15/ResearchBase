import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { CoreClient, CoreSnapshot } from '@researchbase/domain/client';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';

/** How long a notice that only informs stays. */
export const NOTICE_MS = 9000;
/** One that can take something back stays until it has been read and thought about. */
export const UNDO_MS = 30_000;
/** Notices shown at once; earlier ones are counted (walkthrough W-I05). */
export const NOTICES_SHOWN = 3;

/** Takes back a move to Trash that a notice tells of. */
export async function undoTrash(core: CoreClient, n: CoreSnapshot['notices'][number]): Promise<void> {
  const there = new Set(core.trashedWorks().map((w) => w.id));
  const ids = n.undo?.trashed.filter((id) => there.has(id)) ?? [];
  core.dismissNotice(n.id);
  if (ids.length) await core.restoreWorks(ids);
}

/** Where a notice that leads somewhere leads: the backups, or the updates (ADR 0064). */
function GoTo({ go, onGone }: { go: 'backup' | 'updates'; onGone: () => void }) {
  const nav = useNav();
  return <button type="button" className="btn btn-sm" onClick={() => { nav.goArea('settings', { section: go }); onGone(); }}>{go === 'backup' ? 'Back up…' : 'See the update…'}</button>;
}

/**
 * Notices from commands. Each says what happened, what was kept and what the user can do. A notice that only informs
 * closes on its own, timed from when it first appeared: a later notice or snapshot does not restart its time
 * (walkthrough W-I05). Errors, the reminder of a backup and the news of an update stay until dismissed.
 */
export function Toasts() {
  const snap = useSnap();
  const core = useCore();
  const firstSeen = useRef(new Map<string, number>());
  useEffect(() => {
    const now = Date.now();
    const seen = firstSeen.current;
    for (const n of snap.notices) if (!seen.has(n.id)) seen.set(n.id, now);
    for (const id of [...seen.keys()]) if (!snap.notices.some((n) => n.id === id)) seen.delete(id);
    const timers = snap.notices
      .filter((n) => n.kind !== 'error' && !n.go)
      .map((n) => setTimeout(() => core.dismissNotice(n.id), Math.max(0, seen.get(n.id)! + (n.undo ? UNDO_MS : NOTICE_MS) - now)));
    return () => timers.forEach(clearTimeout);
  }, [snap.notices, core]);
  // Errors are always shown until dismissed one by one; only notices that inform are counted as earlier and
  // dismissed together (review M10-10).
  const informing = snap.notices.filter((n) => n.kind !== 'error' && !n.go);
  const recent = new Set(informing.slice(-NOTICES_SHOWN).map((n) => n.id));
  const shown = snap.notices.filter((n) => n.kind === 'error' || n.go || recent.has(n.id));
  const earlier = informing.filter((n) => !recent.has(n.id));
  return (
    <div className="toasts" role="status" aria-live="polite">
      {earlier.length > 0 && (
        <div className="toast toast-info small">
          <span className="grow">{earlier.length} earlier notice{earlier.length === 1 ? '' : 's'}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => earlier.forEach((n) => core.dismissNotice(n.id))}>
            Dismiss earlier notices
          </button>
        </div>
      )}
      {shown.map((n) => (
        <div key={n.id} className={`toast toast-${n.kind}`}>
          <span className="grow">{n.text}</span>
          {n.undo && <button type="button" className="btn btn-sm" onClick={() => void undoTrash(core, n)}>Undo</button>}
          {n.go && <GoTo go={n.go} onGone={() => core.dismissNotice(n.id)} />}
          <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => core.dismissNotice(n.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
