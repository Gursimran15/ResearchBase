import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { useSnap } from './core';
import { Dialog } from './components/Dialog';

export type Capability = 'library' | 'pdfImport' | 'referenceImport' | 'search' | 'annotations' | 'wiki' | 'ideas' | 'backup' | 'pdfText' | 'pdfReader' | 'groupWorkspaces' | 'sync' | 'ai' | 'discovery' | 'identifierLookup' | 'zotero' | 'microsoft' | 'backupFolder';

/**
 * Whether the core behind the interface really provides a feature (D-51). The demonstration core reports no
 * capabilities and simulates everything with labels, so every feature counts as present there.
 */
export function useCapability(name: Capability): boolean {
  const caps = useSnap().capabilities;
  return caps === undefined || caps[name] === true;
}

/** A dialog in place of one whose feature the core does not provide yet. */
export function UnavailableDialog({ title, planned, onClose, children }: { title: string; planned: string; onClose: () => void; children?: ReactNode }) {
  return (
    <Dialog title={title} size="sm" onClose={onClose} footer={<button type="button" className="btn btn-primary" onClick={onClose}>Close</button>}>
      <p>Not in this version of ResearchBase. Planned for {planned}.</p>
      {children && <p className="muted">{children}</p>}
    </Dialog>
  );
}

/** Shown in place of a feature the real core does not provide yet. States plainly what works instead. */
export function Unavailable({ title, children, planned }: { title: string; children?: ReactNode; planned: string }) {
  return (
    <div className="page">
      <div className="empty" role="status" style={{ maxWidth: 560, margin: '48px auto', textAlign: 'left' }}>
        <Info size={22} aria-hidden />
        <h2 style={{ margin: '8px 0 4px' }}>{title}</h2>
        <p>Not in this version of ResearchBase. Planned for {planned}.</p>
        {children && <div className="muted">{children}</div>}
      </div>
    </div>
  );
}
