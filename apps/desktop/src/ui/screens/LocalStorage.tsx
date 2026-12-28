import { useEffect, useState } from 'react';
import { HardDrive, Shield } from 'lucide-react';
import { useCore, useSnap } from '../core';
import { desktopBridge } from '../../remote/bridge';
import { relTime, sizeText } from '../format';
import { GroupsPanel } from '../groups/GroupsPanel';
import { isRemote } from '../../remote/remoteCore';

/**
 * Sync and storage (D-51): what is stored where on this computer, backup, and the groups this computer has joined.
 * Nothing here is simulated.
 */
export function LocalStorageScreen({ start }: { start?: string }) {
  const snap = useSnap();
  const core = useCore();
  const files = snap.works.reduce((n, w) => n + w.versions.length, 0);
  const mb = snap.works.reduce((n, w) => n + w.versions.reduce((m, v) => m + v.version.sizeMb, 0), 0);
  const b = snap.settings.backup;
  // Whether main found the data folder inside a known cloud-synchronized folder (REQ-SYNC-05; review M1-02).
  const [cloud, setCloud] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    desktopBridge()?.info().then((i) => {
      const v = (i as { cloudSyncedData?: unknown } | null)?.cloudSyncedData;
      if (live && typeof v === 'boolean') setCloud(v);
    }, () => undefined);
    return () => { live = false; };
  }, []);
  return (
    <div className="page">
      <div className="page-header">
        <h1>Storage on this computer</h1>
      </div>
      <div className="page-body">
      <div className="stack-lg" style={{ maxWidth: 720 }}>
      <section aria-labelledby="ls-local">
        <h2 id="ls-local" className="row" style={{ gap: 6 }}><HardDrive size={16} aria-hidden /> Your personal library</h2>
        <dl className="dl">
          <dt>Papers</dt>
          <dd>{snap.works.length}</dd>
          <dt>PDF files</dt>
          <dd>{files} · {sizeText(mb)}, each stored once by its SHA-256</dd>
          <dt>Free space</dt>
          <dd>{sizeText(snap.sync.deviceFreeMb)}</dd>
          <dt>Where</dt>
          <dd>
            {cloud === true
              ? <span role="alert">This data folder looks like part of a cloud-synchronized folder. A synchronization service copying a database while it is open can damage it: move the data folder to the local application-data folder.</span>
              : cloud === false
                ? 'The data folder on this computer. It is not inside a known cloud-synchronized folder.'
                : 'The data folder on this computer.'}
          </dd>
          <dt>Last backup</dt>
          <dd>{b.lastBackup ? relTime(b.lastBackup) : 'Never'} · <span className="mono small">{b.location}</span></dd>
        </dl>
        <div className="row" style={{ marginTop: 8 }}>
          <button type="button" className="btn btn-primary" onClick={() => void core.runBackup()}>
            <Shield size={13} aria-hidden /> Back up now
          </button>
        </div>
      </section>
      {snap.groups && isRemote(core) ? (
        <GroupsPanel core={core} view={snap.groups} start={start} serverFiles={snap.serverFiles ?? null} />
      ) : (
        <section aria-labelledby="ls-sync">
          <h2 id="ls-sync">Groups</h2>
          <p>Groups are not available here. Your personal library never needs them.</p>
        </section>
      )}
      </div>
      </div>
    </div>
  );
}
