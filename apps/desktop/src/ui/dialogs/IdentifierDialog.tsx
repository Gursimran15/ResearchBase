import { useRef, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { Info } from 'lucide-react';
import { parseIdentifier } from '@researchbase/domain/biblio/identifiers';
import type { IdentifierLookupView, ImportPreviewItem, ReferenceDecision } from '@researchbase/domain/client';
import { useCore, useIsDemo, useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { UnavailableDialog, useCapability } from '../capabilities';
import { isRemote, type RemoteCore } from '../../remote/remoteCore';
import { DestinationPicker, type Destination } from './common';
import { PreviewTable } from './ImportDialog';

/** Add by DOI, arXiv identifier or URL (REQ-LIB-02): looked up at Crossref or arXiv by the core, or simulated in the demonstration. */
export function IdentifierDialog({ onClose }: { onClose: () => void }) {
  const available = useCapability('identifierLookup');
  const core = useCore();
  if (!available) return <UnavailableDialog title="Add by DOI or arXiv ID" planned="version 0.1 (identifier lookup through metadata providers)" onClose={onClose}>Until then, import the PDF and correct its details in Details.</UnavailableDialog>;
  return isRemote(core) ? <IdentifierLookup core={core} onClose={onClose} /> : <IdentifierDialogBody onClose={onClose} />;
}

const DESTINATION = { doi: 'Crossref (api.crossref.org) and, only if Crossref does not know it, doi.org', arxiv: 'arXiv (export.arxiv.org)' } as const;
const REASON: Record<IdentifierLookupView['matches'][number]['reason'], string> = { doi: 'same DOI', arxiv: 'same arXiv identifier', 'title-author-year': 'same title, first author and year', 'citation-key': 'same citation key' };

/**
 * The application's dialog: the identifier is checked here, the user sees exactly what is sent and where before
 * anything is sent (SECURITY, privacy gateway), the core looks it up through its gateway, and a possible duplicate
 * is skipped unless the user chooses to add it or merge it (REQ-LIB-04). `core` is the calls it needs, so tests can
 * give their own.
 */
export function IdentifierLookup({ core, onClose, initial = '' }: { core: Pick<RemoteCore, 'lookupIdentifier' | 'applyReferences'>; onClose: () => void; initial?: string }) {
  const snap = useSnap();
  const [value, setValue] = useState(initial);
  const [view, setView] = useState<IdentifierLookupView | null>(null);
  const [choice, setChoice] = useState<string>('import');
  const [dest, setDest] = useState<Destination>({ projectId: null, collectionId: null });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = parseIdentifier(value);
  const allowed = snap.settings.identifierLookup;
  /** Papers whose details were guessed from their PDF or file name and not checked: a merge replaces them (D-52). */
  const unchecked = new Set(snap.works.filter((w) => w.work.metadataReview).map((w) => w.work.id));
  // The identifier being looked up: an answer for one no longer typed is dropped (review M9-06).
  const asking = useRef<string | null>(null);

  const lookUp = async () => {
    if (!id || busy || !allowed) return;
    setBusy(true);
    setProblem(null);
    setView(null);
    asking.current = value;
    try {
      const v = await core.lookupIdentifier(value);
      if (asking.current !== value) return;
      setView(v);
      setChoice(v.kind === 'new' ? 'import' : 'skip');
    } catch (e) {
      if (asking.current !== value) return;
      setProblem(e instanceof Error ? e.message : 'The identifier could not be looked up.');
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    if (!view) return;
    const decision: ReferenceDecision = choice.startsWith('merge:') ? { index: 0, action: 'merge', mergeInto: choice.slice(6) } : { index: 0, action: choice as 'import' | 'skip' };
    setBusy(true);
    setProblem(null);
    try {
      await core.applyReferences(view.planId, [decision], dest);
      onClose();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The paper could not be added.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Add by DOI or arXiv ID"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          {!view ? (
            <><WhyNot when={!busy && !id && allowed} id="why-identifierdialog-89">Type a DOI (10.…), an arXiv identifier or a link first.</WhyNot>
            <button type="button" className="btn btn-primary" aria-describedby={(!busy && !id && allowed) ? 'why-identifierdialog-89' : undefined} disabled={!id || busy || !allowed} onClick={() => void lookUp()}>
              {busy ? 'Looking up…' : 'Look up'}
            </button></>
          ) : (
            <><WhyNot when={!busy && choice === 'skip'} id="why-identifierdialog-93">{'You chose not to add it: close the window, or choose to add it.'}</WhyNot>
            <button type="button" className="btn btn-primary" aria-describedby={(!busy && choice === 'skip') ? 'why-identifierdialog-93' : undefined} disabled={busy || choice === 'skip'} onClick={() => void add()}>
              {choice.startsWith('merge:') ? 'Merge' : 'Add to library'}
            </button></>
          )}
        </>
      }
    >
      <div className="stack">
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="ident">DOI, arXiv ID or address</label>
          <input
            id="ident"
            className="input mono"
            value={value}
            placeholder="10.xxxx/… or 2301.01234"
            autoComplete="off"
            spellCheck={false}
            readOnly={busy}
            aria-busy={busy}
            onChange={(e) => {
              asking.current = null;
              setValue(e.target.value);
              setView(null);
              setProblem(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && void lookUp()}
          />
          {value.trim() && !id && <div className="field-hint">Enter a DOI (10.…), an arXiv identifier (2301.01234), or a doi.org or arxiv.org address.</div>}
        </div>
        {!allowed ? (
          <div className="callout callout-warn small" role="note">Looking up identifiers online is turned off in Settings › Discovery services. Nothing is sent.</div>
        ) : (
          <div className="callout small" role="note">
            <Info size={14} aria-hidden />
            <span>{id ? <>Look up sends only <strong className="mono">{id.value}</strong> to {DESTINATION[id.kind]}, nothing else from your library.</> : 'Looking up sends only the identifier to Crossref (DOIs) or arXiv (arXiv identifiers), nothing else from your library.'}</span>
          </div>
        )}
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        {/* Always present, so a screen reader announces what was found (review M9-06). */}
        <p className="sr-only" role="status">
          {busy && !view ? 'Looking up…' : view ? `Found: ${view.record.title || 'Untitled'}${view.kind === 'candidate' ? '. It may already be in your library.' : '.'}` : ''}
        </p>
        {view && (
          <>
            <section aria-label="Found" className="stack" style={{ gap: 4 }}>
              <strong>{view.record.title || 'Untitled'}</strong>
              <span className="small">{view.record.authors.length > 6 ? `${view.record.authors.slice(0, 6).join(', ')} and ${view.record.authors.length - 6} more` : view.record.authors.join(', ') || 'No authors given'}</span>
              <span className="small muted">
                {[view.record.venue, view.record.year, view.record.doi && `DOI ${view.record.doi}`, view.record.arxiv && `arXiv ${view.record.arxiv}`].filter(Boolean).join(' · ')} (from {view.service})
              </span>
            </section>
            {view.warnings.length > 0 && (
              <ul className="small" aria-label="Notes on the details" style={{ margin: 0 }}>
                {view.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
            {view.kind === 'candidate' && (
              <fieldset className="stack" style={{ gap: 4 }}>
                <legend className="small">This may already be in your library</legend>
                {view.matches.map((m) => (
                  <label key={m.workId} className="check">
                    <input type="radio" name="ident-choice" value={`merge:${m.workId}`} checked={choice === `merge:${m.workId}`} onChange={(e) => setChoice(e.target.value)} />
                    Merge into “{m.title.slice(0, 70)}” ({REASON[m.reason]}
                    {unchecked.has(m.workId) ? '; its details were guessed from its PDF or file name and are not checked: a merge replaces them' : ''})
                  </label>
                ))}
                <span className="small muted">Merging fills only the details the paper in your library lacks. When its details were guessed from its PDF and not checked, these details replace them</span>
                <label className="check">
                  <input type="radio" name="ident-choice" value="import" checked={choice === 'import'} onChange={(e) => setChoice(e.target.value)} /> Add as a new paper anyway
                </label>
                <label className="check">
                  <input type="radio" name="ident-choice" value="skip" checked={choice === 'skip'} onChange={(e) => setChoice(e.target.value)} /> Don’t add it
                </label>
              </fieldset>
            )}
            <div className="row">
              <label htmlFor="ident-dest" className="small">
                Add to
              </label>
              <DestinationPicker id="ident-dest" snap={snap} value={dest} onChange={setDest} />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function IdentifierDialogBody({ onClose }: { onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const demo = useIsDemo();
  const [value, setValue] = useState('');
  const [items, setItems] = useState<ImportPreviewItem[] | null>(null);
  const [dest, setDest] = useState<Destination>({ projectId: null, collectionId: null });
  const offline = !snap.sync.online;
  const valid = /^(10\.\d{4,9}\/\S+|https?:\/\/\S+|(arxiv:)?\d{4}\.\d{4,5}(v\d+)?)$/i.test(value.trim()) || value.includes('10.');
  return (
    <Dialog
      title="Add by DOI or arXiv ID"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          {!items ? (
            <><WhyNot when={!valid || offline} id="why-identifierdialog-201">{offline ? 'Looking up needs a connection: you are offline.' : 'Type a DOI (10.…), an arXiv identifier or a link first.'}</WhyNot>
            <button type="button" className="btn btn-primary" aria-describedby={(!valid || offline) ? 'why-identifierdialog-201' : undefined} disabled={!valid || offline} onClick={() => setItems(core.previewImport({ kind: 'identifier', value }))}>
              Look up
            </button></>
          ) : (
            <><WhyNot when={items.every((i) => i.decision === 'skip')} id="why-identifierdialog-212">{'Every paper is set to “Don’t add”.'}</WhyNot>
            <button
              type="button"
              className="btn btn-primary"
              aria-describedby={(items.every((i) => i.decision === 'skip')) ? 'why-identifierdialog-212' : undefined} disabled={items.every((i) => i.decision === 'skip')}
              onClick={async () => {
                await core.commitImport(items, dest, 'identifier');
                onClose();
              }}
            >
              Add to library
            </button></>
          )}
        </>
      }
    >
      <div className="stack">
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="ident">DOI, arXiv ID or URL</label>
          <input
            id="ident"
            className="input mono"
            value={value}
            placeholder="10.xxxx/… or 2507.01234"
            onChange={(e) => {
              setValue(e.target.value);
              setItems(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && valid && !offline && setItems(core.previewImport({ kind: 'identifier', value }))}
          />
          {/* Compiled out of production builds: the hint names the synthetic data of the demonstration. */}
          {__RB_DEMO__ && demo && <div className="field-hint">Try a synthetic DOI from Discover, for example one starting with 10.5555/.</div>}
        </div>
        {offline && <div className="callout callout-warn small">Looking up an identifier needs a network connection. You are offline; you can still import PDFs.</div>}
        <div className="callout small">
          <Info size={14} aria-hidden />
          <span>The identifier is sent to the enabled metadata providers (simulated here). The PDF is added only where access permits; otherwise the source link is kept.</span>
        </div>
        {items && (
          <>
            <PreviewTable items={items} onChange={setItems} workTitle={(id) => snap.works.find((w) => w.work.id === id)?.work.title ?? ''} />
            <div className="row">
              <label htmlFor="ident-dest" className="small">
                Destination
              </label>
              <DestinationPicker id="ident-dest" snap={snap} value={dest} onChange={setDest} />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
