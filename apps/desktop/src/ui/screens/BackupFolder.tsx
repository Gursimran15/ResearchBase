import { useState } from 'react';
import type { CloudCopy } from '@researchbase/domain/client';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { CopyList, KeyFile, Keep, Outcome, useSteps, when } from './copies';

const DOING = { 'signing-in': '', copying: 'Copying to your backup folder…', fetching: 'Bringing the copy to this computer…' };
const WORDS = {
  there: 'in your backup folder', remove: 'Remove it from the folder', removed: 'Removed.',
  fetched: 'It is on this computer now. Choose it under Restore below.',
};

/** Encrypted copies of backups in a folder the person chose (D-104). Each step opens when the one before it is done. */
export function BackupFolder({ core, onFetched }: { core: RemoteCore; onFetched: () => void }) {
  const f = useSnap().settings.backupFolder;
  const [copies, setCopies] = useState<CloudCopy[] | null>(null);
  const { waiting, said, run } = useSteps();
  const busy = waiting || f.busy !== null;
  const look = async () => setCopies(await core.backupFolderCopies());
  const choose = () => run(async () => {
    if (!(await core.chooseBackupFolder())) return null;
    setCopies(null);
    return null;
  });
  return (
    <div className="stack">
      <p className="small muted" style={{ margin: 0 }}>A backup beside your library is lost with the disk. Choose a folder on another disk, a USB stick or a network share. Each backup is then copied there too, encrypted.</p>
      <div className="row">
        {f.path && <span className="mono small" data-testid="backup-folder">{f.path}</span>}
        <button type="button" className={`btn btn-sm ${f.path ? '' : 'btn-primary'}`} disabled={busy} onClick={() => void choose()}>{f.path ? 'Choose another…' : 'Choose a folder…'}</button>
        {f.path && <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void run(async () => { await core.forgetBackupFolder(); setCopies(null); return 'Nothing is copied there any more. The copies stay where they are.'; })}>Stop using it</button>}
      </div>
      {f.path && f.sameDisk && <p className="callout callout-warn small" style={{ margin: 0 }}>This folder is on the same disk as your library. If the disk fails, both are lost. A folder on another disk is safer.</p>}
      {f.path && (
        <>
          <KeyFile core={core} keyKept={f.keyKept} busy={busy} run={run} />
          {f.keyKept && (
            <>
              <label className="check">
                <input type="checkbox" checked={f.auto} disabled={busy} onChange={(e) => { const auto = e.target.checked; void run(async () => { await core.setBackupFolder({ auto }); return null; }); }} /> Copy each backup there
              </label>
              <Keep keep={f.keep} busy={busy} hint="Older ones of this library are removed after the next copy. Other files in the folder are never touched." onKeep={(keep) => void run(async () => { await core.setBackupFolder({ keep }); return null; })} />
              <div className="row">
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run(async () => { await core.copyToBackupFolder(); if (copies) await look(); return null; })}>Back up and copy now</button>
                <span className="small muted">{f.lastCopy ? `Last copy ${when(f.lastCopy)}` : 'No copy yet'}</span>
              </div>
            </>
          )}
          <div className="row">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(async () => { await look(); return null; })}>{copies ? 'Look again' : 'Show the copies in the folder'}</button>
          </div>
          {copies && <CopyList copies={copies} words={WORDS} busy={busy} run={run} bring={async (id) => { await core.fetchFromBackupFolder(id); onFetched(); await look(); }} remove={async (id) => { await core.removeFromBackupFolder(id); await look(); }} />}
        </>
      )}
      <Outcome state={f} doing={DOING} said={said} onStop={() => core.stopBackupFolder()} />
    </div>
  );
}
