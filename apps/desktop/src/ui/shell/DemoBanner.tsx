import { useState } from 'react';
import { FlaskConical, RotateCcw, Wifi, WifiOff } from 'lucide-react';
import { useCore, useSnap } from '../core';
import { Dialog } from '../components/Dialog';

/**
 * Persistent label for the prototype (review P1-1): synthetic data, no files
 * uploaded, AI and synchronization simulated. Persona switch stands in for
 * another person on another device.
 */
export function DemoBanner() {
  const core = useCore();
  const snap = useSnap();
  const [confirmReset, setConfirmReset] = useState(false);
  const [about, setAbout] = useState(false);
  return (
    <div className="demo-banner" role="region" aria-label="Prototype notice">
      <FlaskConical size={14} aria-hidden />
      <strong>Synthetic demo</strong>
      <span>· no files uploaded · AI, sync, Zotero and providers simulated</span>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAbout(true)}>
        What is real?
      </button>
      <span className="spacer" />
      <label className="row" htmlFor="persona-select">
        <span className="muted">Viewing as</span>
        <select
          id="persona-select"
          className="persona-select"
          value={snap.me.id}
          onChange={(e) => void core.switchPersona(e.target.value)}
          title="Each persona stands for a different person on their own device"
        >
          {snap.personas.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.role}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className={`btn btn-sm ${snap.sync.online ? '' : 'btn-danger'}`}
        onClick={() => void core.setOnline(!snap.sync.online)}
        aria-pressed={!snap.sync.online}
        title="Simulate losing and regaining the network on this device"
      >
        {snap.sync.online ? <Wifi size={13} aria-hidden /> : <WifiOff size={13} aria-hidden />}
        {snap.sync.online ? 'Online' : 'Offline'}
      </button>
      <button type="button" className="btn btn-sm" onClick={() => setConfirmReset(true)}>
        <RotateCcw size={13} aria-hidden /> Reset demo
      </button>
      {confirmReset && (
        <Dialog
          title="Reset the demonstration?"
          size="sm"
          onClose={() => setConfirmReset(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setConfirmReset(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void core.resetDemo();
                  setConfirmReset(false);
                }}
              >
                Reset
              </button>
            </>
          }
        >
          <p>All personas, libraries, notes and simulated server data return to the synthetic starting state. This only affects the demonstration stored in this browser.</p>
        </Dialog>
      )}
      {about && (
        <Dialog title="What this prototype is" onClose={() => setAbout(false)} wide>
          <div className="stack">
            <p>
              This is an interactive prototype of ResearchBase built with synthetic, fictional data. It runs entirely in this browser and makes no network request. It exists so the product can be evaluated before the real application is built.
            </p>
            <h3>Real in the prototype</h3>
            <ul>
              <li>The interface, navigation, tabs, panels, keyboard use and themes.</li>
              <li>The policy rules the product will enforce, as tested code: who may see which paper, file and annotation; when AI content may be shown in each reading pass; which papers a synchronization rule keeps on a device; which files may be shared; how concurrent offline edits become conflicts; what happens on revocation; BibTeX and TeX export with stable keys; wiki links and backlinks.</li>
            </ul>
            <h3>Simulated</h3>
            <ul>
              <li>The group server, other people and their devices (switch persona to act as them), uploads, downloads and storage.</li>
              <li>AI: answers come from authored examples and text matching, not a model. Quotations are still checked against the text.</li>
              <li>Zotero, Microsoft, discovery providers (OpenAlex, Crossref, arXiv), sign-in and backups.</li>
              <li>Papers are rendered from structured synthetic text, not from PDF files.</li>
            </ul>
            <p className="muted">Production builds of the interface do not contain the simulated core or the synthetic data.</p>
          </div>
        </Dialog>
      )}
    </div>
  );
}
