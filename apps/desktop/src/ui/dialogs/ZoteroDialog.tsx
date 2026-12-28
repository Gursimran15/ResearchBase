import { useEffect, useMemo, useRef, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { ChevronDown, ChevronRight, Info } from 'lucide-react';
import type { ImportPreviewItem, ZoteroCollectionTreeNode, ZoteroOptions } from '@researchbase/domain/client';
import { useCore, useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { UnavailableDialog, useCapability } from '../capabilities';
import { Segmented } from '../components/bits';
import { DestinationPicker, destinationLabel, type Destination } from './common';
import { PreviewTable } from './ImportDialog';
import { ZoteroImport } from './ZoteroImport';
import { isRemote } from '../../remote/remoteCore';
import './dialogs.css';

function descendants(n: ZoteroCollectionTreeNode): string[] {
  return n.children.flatMap((c) => [c.key, ...descendants(c)]);
}

function countItems(n: ZoteroCollectionTreeNode): number {
  const s = new Set<string>();
  const walk = (x: ZoteroCollectionTreeNode) => {
    x.itemKeys.forEach((k) => s.add(k));
    x.children.forEach(walk);
  };
  walk(n);
  return s.size;
}

function TriCheck({ checked, indeterminate, disabled, onChange, label }: { checked: boolean; indeterminate: boolean; disabled?: boolean; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" checked={checked} disabled={disabled} onChange={onChange} aria-label={label} aria-checked={indeterminate ? 'mixed' : checked} />;
}

/**
 * Zotero import (REQ-ZOT-01..07, P1-7): nested collections chosen from a tree,
 * content types as separate choices, citation keys preserved, personal
 * workspace by default. In the application, the core reads Zotero's local API
 * (`ZoteroImport`, D-55); the demonstration keeps its simulated dialog below.
 */
export function ZoteroDialog({ onClose }: { onClose: () => void }) {
  const available = useCapability('zotero');
  const core = useCore();
  if (!available) return <UnavailableDialog title="Import from Zotero" planned="version 0.1 (Zotero import)" onClose={onClose}>Until then, export a BibTeX or RIS file from Zotero and use Import references.</UnavailableDialog>;
  return isRemote(core) ? <ZoteroImport core={core} onClose={onClose} /> : <ZoteroDialogBody onClose={onClose} />;
}

function ZoteroDialogBody({ onClose }: { onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const tree = useMemo(() => core.zoteroTree(), [core]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(() => new Set(tree.libraries.flatMap((l) => l.collections.flatMap((c) => [c.key, ...descendants(c)]))));
  const [opts, setOpts] = useState<ZoteroOptions>({ metadata: true, pdfs: true, notes: true, tags: true, annotations: false, mode: 'one-time', keyPolicy: 'keep-native' });
  const [items, setItems] = useState<ImportPreviewItem[] | null>(null);
  const [dest, setDest] = useState<Destination>({ projectId: null, collectionId: null });
  const [busy, setBusy] = useState(false);

  // Collections included because an ancestor is checked.
  const inherited = useMemo(() => {
    const s = new Set<string>();
    const walk = (nodes: ZoteroCollectionTreeNode[], on: boolean) => {
      for (const n of nodes) {
        if (on) s.add(n.key);
        walk(n.children, on || selected.has(n.key));
      }
    };
    tree.libraries.forEach((l) => walk(l.collections, false));
    return s;
  }, [tree, selected]);

  const toggle = (n: ZoteroCollectionTreeNode) => {
    const next = new Set(selected);
    if (next.has(n.key)) next.delete(n.key);
    else {
      next.add(n.key);
      // The parent now covers its subtree.
      descendants(n).forEach((k) => next.delete(k));
    }
    setSelected(next);
  };

  const renderNodes = (nodes: ZoteroCollectionTreeNode[], depth: number) =>
    nodes.map((n) => {
      const isOpen = open.has(n.key);
      const desc = descendants(n);
      const checked = selected.has(n.key) || inherited.has(n.key);
      const indeterminate = !checked && desc.some((k) => selected.has(k));
      return (
        <div key={n.key} role="treeitem" aria-expanded={n.children.length ? isOpen : undefined} aria-selected={checked}>
          <div className="ztree-row" style={{ paddingLeft: depth * 18 }}>
            {n.children.length ? (
              <button
                type="button"
                className="twisty"
                aria-label={isOpen ? `Collapse ${n.name}` : `Expand ${n.name}`}
                onClick={() => {
                  const o = new Set(open);
                  if (o.has(n.key)) o.delete(n.key);
                  else o.add(n.key);
                  setOpen(o);
                }}
              >
                {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
            ) : (
              <span style={{ width: 18 }} />
            )}
            <label className="check">
              <TriCheck checked={checked} indeterminate={indeterminate} disabled={inherited.has(n.key)} onChange={() => toggle(n)} label={n.name} />
              {n.name}
            </label>
            <span className="muted small">
              {countItems(n)} item{countItems(n) === 1 ? '' : 's'}
              {inherited.has(n.key) ? ' · included with parent' : ''}
            </span>
          </div>
          {isOpen && n.children.length > 0 && <div role="group">{renderNodes(n.children, depth + 1)}</div>}
        </div>
      );
    });

  const options: { key: keyof ZoteroOptions; label: string; hint: string }[] = [
    { key: 'metadata', label: 'Metadata', hint: 'Always imported' },
    { key: 'pdfs', label: 'Available PDFs', hint: 'Copied into the library' },
    { key: 'notes', label: 'Notes', hint: 'As private notes' },
    { key: 'tags', label: 'Tags', hint: '' },
    { key: 'annotations', label: 'PDF annotations', hint: 'Where Zotero stores them' },
  ];

  const toImport = items?.filter((i) => i.decision !== 'skip').length ?? 0;

  return (
    <Dialog
      title="Import from Zotero"
      onClose={onClose}
      size="xl"
      footer={
        <>
          {items && <span className="muted small grow">Into: {destinationLabel(snap, dest)}</span>}
          {items && (
            <button type="button" className="btn" onClick={() => setItems(null)}>
              Back
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          {!items ? (
            <><WhyNot when={selected.size === 0} id="why-zoterodialog-151">{'Tick a collection or the whole library first.'}</WhyNot>
            <button type="button" className="btn btn-primary" aria-describedby={(selected.size === 0) ? 'why-zoterodialog-151' : undefined} disabled={selected.size === 0} onClick={() => setItems(core.previewImport({ kind: 'zotero', collectionKeys: [...selected], options: opts }))}>
              Preview {selected.size ? `(${selected.size} collection${selected.size > 1 ? 's' : ''})` : ''}
            </button></>
          ) : (
            <><WhyNot when={!busy && toImport === 0} id="why-zoterodialog-160">{'Nothing to import: everything ticked is in your library already.'}</WhyNot>
            <button
              type="button"
              className="btn btn-primary"
              aria-describedby={(!busy && toImport === 0) ? 'why-zoterodialog-160' : undefined} disabled={busy || toImport === 0}
              onClick={async () => {
                setBusy(true);
                await core.commitImport(items, dest, `zotero-${opts.mode}`);
                setBusy(false);
                onClose();
              }}
            >
              Import {toImport}
            </button></>
          )}
        </>
      }
    >
      {!items ? (
        <div className="grid-2">
          <div>
            <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>
              Choose collections
            </div>
            <div className="ztree" role="tree" aria-label="Zotero collections" aria-multiselectable="true">
              {tree.libraries.map((l) => (
                <div key={l.id}>
                  <div className="ztree-lib">
                    {l.name} <span className="muted small">({l.kind === 'group' ? 'Zotero group library' : 'personal library'})</span>
                  </div>
                  {renderNodes(l.collections, 0)}
                </div>
              ))}
            </div>
            <p className="muted small" style={{ marginTop: 6 }}>
              Checking a collection includes all its subcollections. The hierarchy is kept as nested folders. Zotero group permissions are not imported as ResearchBase permissions.
            </p>
          </div>
          <div className="stack">
            <div>
              <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>
                What to import
              </div>
              {options.map((o) => (
                <label key={o.key} className="check" style={{ display: 'flex', marginBottom: 4 }}>
                  <input type="checkbox" checked={opts[o.key] as boolean} disabled={o.key === 'metadata'} onChange={(e) => setOpts({ ...opts, [o.key]: e.target.checked })} />
                  {o.label}
                  {o.hint && <span className="muted small">· {o.hint}</span>}
                </label>
              ))}
            </div>
            <div className="field">
              <label>Connection</label>
              <Segmented<ZoteroOptions['mode']>
                label="Connection"
                value={opts.mode}
                onChange={(mode) => setOpts({ ...opts, mode })}
                options={[
                  { value: 'one-time', label: 'One-time import' },
                  { value: 'linked', label: 'Linked collection' },
                ]}
              />
              <div className="field-hint">{opts.mode === 'linked' ? 'Retrieves new and updated items on request. Simulated in the prototype: refreshes on demand.' : 'Copies the items now; later Zotero changes are not followed.'}</div>
            </div>
            <div className="field">
              <label>Citation keys</label>
              <Segmented<ZoteroOptions['keyPolicy']>
                label="Citation keys"
                value={opts.keyPolicy}
                onChange={(keyPolicy) => setOpts({ ...opts, keyPolicy })}
                options={[
                  { value: 'keep-native', label: 'Zotero’s key' },
                  { value: 'prefer-bbt', label: 'Prefer Better BibTeX key' },
                ]}
              />
              <div className="field-hint">Existing keys are preserved exactly. When the two sources disagree you will see both; the other is kept as an alias so existing documents still compile.</div>
            </div>
            <div className="callout small">
              <Info size={14} aria-hidden />
              <span>Read through Zotero’s local API on this computer (simulated). Zotero’s database file is never opened. Nothing is sent over the network.</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="stack">
          <div className="row-wrap small">
            <span>
              {items.length} item{items.length === 1 ? '' : 's'} (each listed once, even when in several collections)
            </span>
            <span>· {items.filter((i) => i.duplicateOf).length} already in your library</span>
            <span>· {items.filter((i) => i.keyNote).length} key conflict{items.filter((i) => i.keyNote).length === 1 ? '' : 's'}</span>
            <span className="spacer" />
            <label htmlFor="zot-dest">Destination</label>
            <DestinationPicker id="zot-dest" snap={snap} value={dest} onChange={setDest} />
          </div>
          {dest.projectId && snap.projects.find((p) => p.id === dest.projectId)?.workspaceId !== snap.workspaces.find((w) => w.kind === 'personal')?.id && (
            <div className="callout callout-warn small">You chose a shared project: the bibliographic details become visible to its members. Notes stay private and PDFs stay on this computer until you share them.</div>
          )}
          <PreviewTable items={items} onChange={setItems} workTitle={(id) => snap.works.find((w) => w.work.id === id)?.work.title ?? ''} />
        </div>
      )}
    </Dialog>
  );
}
