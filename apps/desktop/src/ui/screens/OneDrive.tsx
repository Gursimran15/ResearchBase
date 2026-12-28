import { useId, useState } from 'react';
import type { CloudCopy } from '@researchbase/domain/client';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { CopyList, KeyFile, Keep, Outcome, useSteps, when } from './copies';

const WHO: Record<string, string> = { common: 'Any Microsoft account', organizations: 'Work and school accounts', consumers: 'Personal accounts', one: 'Accounts of one organisation' };
const DOING = { 'signing-in': 'Waiting for the sign-in in your browser…', copying: 'Copying to OneDrive…', fetching: 'Bringing the copy to this computer…' } as const;
const WORDS = {
  there: 'in OneDrive', remove: 'Remove it from OneDrive', removed: 'Removed. OneDrive may keep it in its recycle bin for a time.',
  fetched: 'It is on this computer now. Restore it under Backup and restore.',
};

/**
 * Encrypted copies of one's own backups in OneDrive (REQ-MS-01): the registration its owner made, the sign-in, the key
 * file, and the copies. Each step opens when the one before it is done.
 */
export function OneDrive({ core }: { core: RemoteCore }) {
  const m = useSnap().settings.microsoft;
  const id = useId();
  const listed = Object.hasOwn(WHO, m.tenant) && m.tenant !== 'one';
  const [client, setClient] = useState(m.clientId);
  const [who, setWho] = useState(listed ? m.tenant : 'one');
  const [tenant, setTenant] = useState(listed ? '' : m.tenant);
  const [copies, setCopies] = useState<CloudCopy[] | null>(null);
  const { waiting, said, run } = useSteps();
  const busy = waiting || m.busy !== null;

  const look = async () => setCopies(await core.oneDriveCopies());
  const named = who === 'one' ? tenant.trim() : who;
  // Who may sign in belongs to a registration of one's own: the installation's brings its own (review M53-B-10).
  const own = !m.builtIn || client.trim() !== '';
  const changed = client.trim() !== m.clientId || (own && named !== m.tenant);
  const register = () => run(async () => {
    await core.setOneDrive({ clientId: client, tenant: named });
    setCopies(null);
    return client.trim() ? 'Saved. You can sign in now.' : m.builtIn ? 'Removed. ResearchBase’s own registration is used.' : 'Removed. Nothing is asked of Microsoft.';
  });

  const form = (
      <form className="stack" aria-label="Registration at Microsoft" onSubmit={(e) => { e.preventDefault(); void register(); }}>
        <div className="field">
          <label htmlFor={`${id}-app`}>Application identifier</label>
          <input id={`${id}-app`} className="input mono" value={client} disabled={busy} spellCheck={false} placeholder="00000000-0000-0000-0000-000000000000" onChange={(e) => setClient(e.target.value)} />
          <span className="field-hint">{m.builtIn ? 'Only where your institution asks you to use a registration of its own. It is not a secret.' : 'Microsoft lets only registered applications in, and ResearchBase brings no registration. You or your institution make one; the guide “Microsoft setup” in ResearchBase’s documentation says how. It is not a secret.'}</span>
        </div>
        <div className="field">
          <label htmlFor={`${id}-who`}>Who may sign in</label>
          <select id={`${id}-who`} className="select" value={who} disabled={busy || !own} onChange={(e) => setWho(e.target.value)}>
            {Object.entries(WHO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <span className="field-hint">As chosen in the registration.</span>
        </div>
        {who === 'one' && (
          <div className="field">
            <label htmlFor={`${id}-org`}>Identifier of the organisation</label>
            <input id={`${id}-org`} className="input mono" value={tenant} disabled={busy || !own} spellCheck={false} onChange={(e) => setTenant(e.target.value)} />
          </div>
        )}
        <div className="row">
          <button type="submit" className="btn btn-sm" disabled={busy || !changed || (who === 'one' && !named)}>Save</button>
          {changed && m.connected && <span className="small muted">Another registration ends the sign-in here.</span>}
        </div>
      </form>
  );

  return (
    <div className="stack">
      {m.builtIn && <p className="small">ResearchBase brings its own registration at Microsoft{m.clientId ? ', but the one below is used' : ''}. You need no identifier: sign in, and ResearchBase asks for its own folder in your OneDrive.</p>}
      {m.builtIn ? (
        <details open={!!m.clientId}>
          <summary className="small">A registration of your own or of your institution</summary>
          {form}
        </details>
      ) : form}
      {(m.clientId || m.builtIn) && (
        <div className="row">
          {m.connected ? (
            <>
              <span className="small">Signed in{m.account ? ` as ${m.account}` : ''}</span>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(async () => { await core.disconnectOneDrive(); setCopies(null); return 'Signed out on this computer. The copies stay in OneDrive.'; })}>Sign out</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run(async () => { await core.connectOneDrive(); return null; })}>Sign in with Microsoft…</button>
              <span className="small muted">In your browser. ResearchBase asks for its own folder in your OneDrive, not for your other files.</span>
            </>
          )}
        </div>
      )}

      {m.connected && (
        <>
          <KeyFile core={core} keyKept={m.keyKept} busy={busy} run={run} />
          {m.keyKept && (
            <>
              <label className="check">
                <input type="checkbox" checked={m.onedriveBackup} disabled={busy} onChange={(e) => { const on = e.target.checked; void run(async () => { await core.setOneDrive({ onedriveBackup: on }); return null; }); }} /> Copy each backup to OneDrive
              </label>
              <Keep keep={m.keep} busy={busy} hint="Older ones of this library are removed after the next copy. OneDrive may keep them in its recycle bin for a time, where they still use space." onKeep={(keep) => void run(async () => { await core.setOneDrive({ keep }); return null; })} />
              <div className="row">
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run(async () => { await core.copyToOneDrive(); if (copies) await look(); return null; })}>Back up and copy now</button>
                <span className="small muted">{m.lastCopy ? `Last copy ${when(m.lastCopy)}` : 'No copy yet'}</span>
              </div>
            </>
          )}
          <div className="row">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(async () => { await look(); return null; })}>{copies ? 'Look again' : 'Show the copies in OneDrive'}</button>
          </div>
          {copies && <CopyList copies={copies} words={WORDS} busy={busy} run={run} bring={async (c) => { await core.fetchFromOneDrive(c); await look(); }} remove={async (c) => { await core.removeFromOneDrive(c); await look(); }} />}
        </>
      )}

      <Outcome state={m} doing={DOING} said={said} onStop={() => core.stopOneDrive()} />
      <p className="small muted" style={{ margin: 0 }}>
        Optional. The library itself never goes to OneDrive, and groups do not use this. This part was tested with a stand-in for Microsoft’s service, not yet with the service itself.
      </p>
    </div>
  );
}
