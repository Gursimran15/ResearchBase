import { useState } from 'react';
import type { UpdateChannel, UpdateTarget } from '@researchbase/domain/update/version';
import type { UpdateView } from '@researchbase/domain/update/view';
import type { RemoteCore } from '../../remote/remoteCore';
import { relTime } from '../format';

export type UpdatesCore = Pick<RemoteCore, 'updateCheck' | 'updateDownload' | 'updateInstall' | 'updateSettings'>;

/** How this copy was installed, in words. */
export const INSTALLED_AS: Record<UpdateTarget, string> = {
  'windows-installer': 'Windows, installed with the installer',
  'windows-zip': 'Windows, unpacked from the ZIP',
  'mac-arm64': 'macOS, Apple silicon',
  'mac-x64': 'macOS, Intel',
  'linux-appimage': 'Linux, the AppImage',
  'linux-deb': 'Linux, the .deb package',
};

/** What installing does, said before the button is pressed (ADR 0064 §9.7 to §9.10). */
export const INSTALL_WORDS: Record<UpdateTarget, { button: string; before: string }> = {
  'windows-installer': { button: 'Install and restart', before: 'A backup of your library is made first. ResearchBase then closes, the installer replaces this version without uninstalling it, and ResearchBase starts again.' },
  'linux-appimage': { button: 'Install and restart', before: 'A backup of your library is made first. The new AppImage then takes this one’s place under the same name, the old one is kept beside it as .previous, and ResearchBase starts again.' },
  'linux-deb': { button: 'Install…', before: 'A backup of your library is made first. Your system then asks for your password to install the package.' },
  'mac-arm64': { button: 'Open the new version…', before: 'A backup of your library is made first. The new version’s disk image is then opened, and you drag ResearchBase into Applications yourself.' },
  'mac-x64': { button: 'Open the new version…', before: 'A backup of your library is made first. The new version’s disk image is then opened, and you drag ResearchBase into Applications yourself.' },
  'windows-zip': { button: 'Show the new version…', before: 'A backup of your library is made first. The new version is then shown in its folder, and you put it in place of this one yourself.' },
};

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0)} MB`;

/**
 * Settings › Updates (ADR 0064 §6, REQ-UPD-01 to 06): the running version and how it was installed, the channel,
 * automatic checks, a check by hand, the release notes of a newer signed version, its download and its installation.
 * Each step ends with what the core said, in words.
 */
export function Updates({ core, view, openPage }: { core: UpdatesCore | null; view: UpdateView | undefined; openPage?: (url: string) => void }) {
  const [problem, setProblem] = useState('');
  if (!core || !view) {
    return (
      <section aria-labelledby="set-updates">
        <h2 id="set-updates">Updates</h2>
        <p className="lead">Updates are checked by the ResearchBase desktop application. Download new versions from the releases page.</p>
      </section>
    );
  }
  const run = (step: () => Promise<unknown>) => {
    setProblem('');
    step().catch((e: unknown) => setProblem(e instanceof Error ? e.message : 'That did not work. Try again.'));
  };
  const setChannel = (channel: UpdateChannel | null) => run(() => core.updateSettings({ updates: { channel, auto: view.auto } }));
  const setAuto = (auto: boolean) => run(() => core.updateSettings({ updates: { channel: view.chosen, auto } }));
  const busy = view.busy !== null;
  const offer = view.offer;
  const words = view.target ? INSTALL_WORDS[view.target] : null;
  const page = openPage ? <button type="button" className="link-btn" onClick={() => openPage(view.page)}>the releases page</button> : 'the releases page';

  return (
    <section aria-labelledby="set-updates" data-testid="updates">
      <h2 id="set-updates">Updates</h2>
      <p className="lead">
        ResearchBase {view.running}
        {view.target ? ` · ${INSTALLED_AS[view.target]}` : ''}
      </p>
      {!view.target && <p className="muted">This copy was not installed from a release file, so it does not install updates itself. Download new versions from {page}.</p>}
      {view.running === '0.0.0-rehearsal' && (
        <p className="callout callout-warn small" role="note" data-testid="update-rehearsal">
          A rehearsal build, never published: it takes updates only from a test source on this computer, signed with a test key.
        </p>
      )}
      {!view.keys && <p className="callout callout-warn small" role="note">This build carries no key to check updates with, so it cannot check. Download new versions from {page}.</p>}

      <fieldset className="stack">
        <legend>Channel</legend>
        <label className="check">
          <input type="radio" name="update-channel" checked={view.channel === 'stable'} onChange={() => setChannel('stable')} disabled={busy} />
          <span><strong>Stable</strong> · finished versions only</span>
        </label>
        <label className="check">
          <input type="radio" name="update-channel" checked={view.channel === 'prerelease'} onChange={() => setChannel('prerelease')} disabled={busy} />
          <span><strong>Prerelease</strong> · release candidates too, which may still change</span>
        </label>
        <p className="muted small">
          {view.chosen === null ? `${view.channel === 'stable' ? 'Stable' : 'Prerelease'} is the default for this version.` : <>You chose this channel. <button type="button" className="link-btn" onClick={() => setChannel(null)} disabled={busy}>Use the default</button></>}
        </p>
      </fieldset>

      <label className="check">
        <input type="checkbox" checked={view.auto} onChange={(e) => setAuto(e.target.checked)} disabled={busy || !view.keys} />
        <span>Check for updates automatically, at most once a day</span>
      </label>
      <p className="muted small">Off unless you turn it on. A check asks GitHub which releases exist; nothing of your library is sent. Nothing is downloaded or installed without you.</p>

      <div className="row">
        <button type="button" className="btn" onClick={() => run(() => core.updateCheck())} disabled={busy || !view.keys}>
          {view.busy === 'checking' ? 'Checking…' : 'Check for updates'}
        </button>
        {/* A check that did not reach GitHub is a try, not a check (review R7-3-10). */}
        <span className="muted small" data-testid="update-last">{!view.lastCheck ? 'Not checked yet.' : view.lastCheckMissed ? `Last tried ${relTime(view.lastCheck)}; that check did not get an answer it could use.` : `Last checked ${relTime(view.lastCheck)}.`}</span>
      </div>

      {offer && (
        <div className="callout callout-info stack" data-testid="update-offer">
          <h3>ResearchBase {offer.version} is available</h3>
          <p className="muted small">Signed by the ResearchBase authors and checked before it is used · {offer.fileName} · {mb(offer.size)}</p>
          {offer.notes.trim() ? (
            // Shown as text: the notes come from the release page and are not signed, as the window says (review R7-3-10).
            <>
              <p className="muted small" id="update-notes-said">What is new, from the release page. The notes are not part of what is signed.</p>
              <div className="release-notes" role="region" aria-label="What is new" aria-describedby="update-notes-said" style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }} tabIndex={0}>{offer.notes}</div>
            </>
          ) : <p className="muted">The release has no notes. They are on {page}.</p>}
          {!offer.ready ? (
            <button type="button" className="btn btn-primary" onClick={() => run(() => core.updateDownload())} disabled={busy}>
              {view.busy === 'downloading' ? 'Downloading…' : `Download (${mb(offer.size)})`}
            </button>
          ) : words ? (
            <>
              <p className="small">{words.before}</p>
              <button type="button" className="btn btn-primary" onClick={() => run(() => core.updateInstall())} disabled={busy}>
                {view.busy === 'installing' ? 'Making the backup…' : words.button}
              </button>
            </>
          ) : null}
        </div>
      )}

      {view.said && (
        <p className={`callout small ${view.said.kind === 'failed' || view.said.kind === 'refused' ? 'callout-warn' : view.said.kind === 'current' ? 'callout-ok' : 'callout-info'}`} role="status" data-testid="update-said">
          {view.said.text}
          {(view.said.kind === 'failed' || view.said.kind === 'refused' || view.said.kind === 'later') && openPage && <> You can also download it from {page}.</>}
        </p>
      )}
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
    </section>
  );
}
