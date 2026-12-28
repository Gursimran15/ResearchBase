import { useState } from 'react';
import { authorLine } from '@researchbase/domain/library/savedSearch';
import { Dialog } from '../components/Dialog';
import { useCore, useSnap } from '../core';
import { plural } from '../format';

/** Citation keys that may mean several papers: only the person knows which one a manuscript cites (U-31, U-37). */
export function SharedKeysDialog({ onClose }: { onClose: () => void }) {
  const core = useCore();
  const snap = useSnap();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settle = async (key: string, workId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await core.settleSharedKey(key, workId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This could not be saved.');
    } finally {
      setBusy(false);
    }
  };
  const left = snap.sharedKeys;
  const keyOf = (id: string) => snap.works.find((x) => x.work.id === id)?.work.citationKey.toLowerCase();
  return (
    <Dialog title="Citation keys that may mean more than one paper" onClose={onClose} wide footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      {left.length === 0 ? <p className="small">Every citation key means one paper now.</p> : (
        <p className="small">An import or an earlier version can give one key to several papers. If a document of yours cites {left.length === 1 ? 'this key' : 'one of these keys'}, choose the paper it means there. {plural(left.length, 'key')} to decide.</p>
      )}
      {error && <p className="callout callout-warn small" role="alert">{error}</p>}
      {left.map((s) => (
        <section key={s.key} aria-label={`Key ${s.key}`} style={{ marginTop: 14 }}>
          <h3 style={{ fontSize: 13 }}><code>{s.key}</code></h3>
          <p className="small muted">{s.same ? 'Several papers have this key, now or from earlier. The one you choose keeps it; a paper that uses it now and is not chosen gets a letter after it.' : s.workIds.some((id) => keyOf(id) === s.key.toLowerCase()) ? 'One of these papers has this key, and an earlier version may have exported it for another. If you choose another one, the paper that has it now gets a letter after it.' : 'No key was stored when it was exported, so it is not known which paper was meant.'}</p>
          <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
            {s.workIds.map((id) => {
              const w = snap.works.find((x) => x.work.id === id)?.work;
              if (!w) return null;
              const title = w.title || 'Untitled';
              return (
                <li key={id} className="row" style={{ gap: 8 }}>
                  <span className="grow small">{title}<br /><span className="muted">{[authorLine(w) || 'Authors not known', w.year].filter(Boolean).join(' · ')}</span></span>
                  <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${s.key} means “${title}”`} onClick={() => void settle(s.key, id)}>It means this one</button>
                </li>
              );
            })}
          </ul>
          {!s.same && <button type="button" className="link-btn small" disabled={busy} aria-label={`I do not know what ${s.key} means`} onClick={() => void settle(s.key, null)}>I do not know, or no document cites it</button>}
        </section>
      ))}
    </Dialog>
  );
}
