import { useId } from 'react';
import { Dialog } from '../components/Dialog';
import { KEEP_CHOICES, type Why } from './whyKept';

/** Why something of a group is, or is not, on this computer (REQ-SYNC-15), with the way to change it. */
export function WhyKeptDialog({ why, onChange, onClose }: { why: Why; onChange?: (() => void) | undefined; onClose: () => void }) {
  // The explanation's first lines are the dialog's description, so that they are read with the title, not only the
  // buttons (R5-5-10); the rest is read in turn, not all at once on opening (review R5-5b-03).
  const id = useId();
  return (
    <Dialog
      title={why.title}
      describedBy={id}
      onClose={onClose}
      footer={
        <>
          {onChange && <button type="button" className="btn" onClick={onChange}>Change what is kept…</button>}
          <button type="button" className="btn btn-primary" onClick={onClose}>Close</button>
        </>
      }
    >
      <div className="stack" data-testid="why-kept">
        <div className="stack" id={id}>{why.lines.slice(0, 2).map((l) => <p key={l} className="small" style={{ margin: 0 }}>{l}</p>)}</div>
        {why.lines.slice(2).map((l) => <p key={l} className="small" style={{ margin: 0 }}>{l}</p>)}
        <p className="small muted" style={{ margin: 0 }}>{KEEP_CHOICES}</p>
        <p className="small muted" style={{ margin: 0 }}>Only for this computer: the group is not told, and what may be read does not change.</p>
      </div>
    </Dialog>
  );
}
