import { useId, useState } from 'react';
import type { CloudCopy, CopyState } from '@researchbase/domain/client';
import type { RemoteCore } from '../../remote/remoteCore';
import { saveBytes } from '../dialogs/common';

// What the places for encrypted copies of backups share: OneDrive (`OneDrive.tsx`) and a folder (`BackupFolder.tsx`).

const size = (n: number) => (n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const when = (t: string) => new Date(t).toLocaleString();

export type Run = (what: () => Promise<string | null>) => Promise<void>;
/** One thing at a time, and what came of it in words. */
export function useSteps(): { waiting: boolean; said: { ok: boolean; text: string } | null; run: Run } {
  const [waiting, setWaiting] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const run: Run = async (what) => {
    setWaiting(true);
    setSaid(null);
    try {
      const text = await what();
      if (text) setSaid({ ok: true, text });
    } catch (e) {
      setSaid({ ok: false, text: e instanceof Error && e.message ? e.message : 'This did not work.' });
    }
    setWaiting(false);
  };
  return { waiting, said, run };
}

/** Saving the key file, and taking one from another computer. One key file opens the copies of every place. */
export function KeyFile({ core, keyKept, busy, run }: { core: RemoteCore; keyKept: boolean; busy: boolean; run: Run }) {
  const id = useId();
  const save = () => run(async () => {
    const text = await core.backupKey();
    const [name] = /^ResearchBase backup key [0-9a-f]{6}/.exec(text) ?? ['ResearchBase backup key'];
    if (!(await saveBytes(`${name}.txt`, [new TextEncoder().encode(text)], 'text/plain'))) return null;
    await core.backupKeyKept();
    return 'The key file is saved. Keep it where the copies are not, for example on a USB stick or in a password manager.';
  });
  const use = (file: File | undefined) => file && run(async () => {
    if (file.size > 10_000) throw new Error('This file holds no backup key.');
    await core.useBackupKey(await file.text());
    return 'This key is used on this computer now.';
  });
  return (
    <>
      <div className="stack" style={{ gap: 4 }}>
        <div className="row">
          <button type="button" className={`btn btn-sm ${keyKept ? '' : 'btn-primary'}`} disabled={busy} onClick={() => void save()}>{keyKept ? 'Save the backup key again…' : 'Save the backup key…'}</button>
        </div>
        <span className="field-hint">Copies are encrypted on this computer. Without the key file nobody can open them, not you either: if this computer is lost, you need it.</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-key`}>Use a key file from another computer</label>
        <input id={`${id}-key`} type="file" accept=".txt,text/plain" disabled={busy} onChange={(e) => { void use(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
    </>
  );
}

export function Keep({ keep, busy, hint, onKeep }: { keep: number; busy: boolean; hint: string; onKeep: (n: number) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>Copies to keep</label>
      <select id={id} className="select" value={keep} disabled={busy} onChange={(e) => onKeep(Number(e.target.value))}>
        {[...new Set([1, 2, 3, 5, 10, 20, 50, keep])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 1 ? 'The newest' : `The newest ${n}`}</option>)}
      </select>
      <span className="field-hint">{hint}</span>
    </div>
  );
}

export interface PlaceWords { /** "in OneDrive" */ there: string; /** "Remove it from OneDrive" */ remove: string; removed: string; fetched: string }
export function CopyList({ copies, words, busy, run, bring, remove }: { copies: CloudCopy[]; words: PlaceWords; busy: boolean; run: Run; bring: (id: string) => Promise<unknown>; remove: (id: string) => Promise<unknown> }) {
  const [asked, setAsked] = useState<string | null>(null);
  if (!copies.length) return <p className="small muted" style={{ margin: 0 }}>There is no copy {words.there}.</p>;
  return (
    <ul className="stack" aria-label={`Copies ${words.there}`} style={{ listStyle: 'none', margin: 0, padding: 0, gap: 6 }}>
      {copies.map((c) => (
        <li key={c.id} className="row small">
          <span>{when(c.createdAt)} · {size(c.bytes)}{c.otherLibrary ? ' · another library' : ''}</span>
          {c.here ? <span className="muted">on this computer too</span> : (
            <button type="button" className="btn btn-sm" aria-label={`Bring here: ${when(c.createdAt)}`} disabled={busy} onClick={() => void run(async () => { await bring(c.id); return words.fetched; })}>Bring here</button>
          )}
          {asked === c.id ? (
            <>
              <button type="button" className="btn btn-sm btn-danger" autoFocus disabled={busy} onClick={() => void run(async () => { setAsked(null); await remove(c.id); return words.removed; })}>{words.remove}</button>
              <button type="button" className="btn btn-sm" onClick={() => setAsked(null)}>Keep it</button>
            </>
          ) : (
            <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove…: ${when(c.createdAt)}`} disabled={busy} onClick={() => setAsked(c.id)}>Remove…</button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What is under way, with a way to stop it; then what came of the last step, or why the last attempt failed. */
export function Outcome({ state, doing, said, onStop }: { state: CopyState; doing: Record<NonNullable<CopyState['busy']>['what'], string>; said: { ok: boolean; text: string } | null; onStop: () => void }) {
  return (
    <>
      {state.busy && (
        <div className="row">
          <span className="small" role="status">{doing[state.busy.what]}</span>
          {state.busy.part !== null && <progress aria-label="How much is done" max={1} value={state.busy.part} />}
          <button type="button" className="btn btn-sm" onClick={onStop}>Stop</button>
        </div>
      )}
      {said ? <p className={`callout small ${said.ok ? '' : 'callout-warn'}`} role={said.ok ? 'status' : 'alert'}>{said.text}</p>
        : state.lastError && !state.busy && <p className="callout callout-warn small">The last attempt did not succeed: {state.lastError}</p>}
    </>
  );
}
