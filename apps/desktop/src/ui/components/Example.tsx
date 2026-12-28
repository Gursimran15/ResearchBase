import { useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { useCore, useSnap } from '../core';
import { Dialog } from './Dialog';

/** Adds the invented example project, for somebody who has no papers here yet (REQ-REL-03). */
export function AddExample({ small = false }: { small?: boolean }) {
  const core = useCore();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className={`btn ${small ? 'btn-sm' : ''}`} disabled={busy} onClick={() => { setBusy(true); void core.addExample().catch(() => undefined).finally(() => setBusy(false)); }}>
      <FlaskConical size={14} aria-hidden /> {busy ? 'Adding the example…' : 'Look at an example'}
    </button>
  );
}

export function RemoveExample() {
  const core = useCore();
  const snap = useSnap();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => setAsking(false);
  if (!snap.settings.example) return null;
  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => setAsking(true)}>
        Remove the example
      </button>
      {asking && (
        <Dialog
          title="Remove the example?"
          onClose={close}
          footer={
            <>
              <button type="button" className="btn" onClick={close}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => { setBusy(true); void core.removeExample().catch(() => undefined).finally(() => { setBusy(false); close(); }); }}>
                Remove the example
              </button>
            </>
          }
        >
          <p>The example project goes. Its four papers go to Trash with your notes on them, and its wiki pages to the deleted pages, so you can bring them back.</p>
          <p>Papers of your own stay in your library. So do an idea, an open problem or a table of the example that you changed.</p>
        </Dialog>
      )}
    </>
  );
}
