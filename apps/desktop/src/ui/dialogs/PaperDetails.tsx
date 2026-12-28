import { useEffect, useMemo, useState } from 'react';
import type { PaperNote, PaperSource } from '@researchbase/domain/biblio/zoteroView';
import { BookOpen, Download, FileOutput, FileText, FolderPlus, Globe, Pencil, Share2, X } from 'lucide-react';
import type { AiPrivacyMode, Id, ReadingStatus, Work, WorkVersion } from '@researchbase/domain/types';
import { isConfirmed, keptByState, type PublicState } from '@researchbase/domain/ai/privacy';
import { betterKey } from '@researchbase/domain/biblio/bibtex';
import { ENTRY_LABEL, knownType, placeOf } from '@researchbase/domain/biblio/fields';
import { libraryKeys } from './common';
import { useCore, useSnap } from '../core';
import { useCapability } from '../capabilities';
import { useNav } from '../nav';
import { CoreError, isRemote, type RemoteCore } from '../../remote/remoteCore';
import { Pill } from '../components/bits';
import { ReadingHistory } from '../components/ReadingHistory';
import { RESIDENCY_LABEL, ResidencyIcon, STATUS_LABEL, authorsFull, citationsLabel, yearLabel, isPersonalWork, memberName, projectName, shortDate, whereItLives } from '../format';
import { ExportDialog } from './ExportDialog';
import { STATUS_OPTIONS, WorkDetailsDialog } from './WorkDetailsDialog';
import { isOtherFile, SaveCopy } from '../components/SaveCopy';
import { AddPdf } from './AddPdf';
import { CheckDetailsDialog } from './CheckDetailsDialog';
import { SOURCE_LABEL, SOURCED_FIELDS, sourceOf, type SourcedField } from '@researchbase/domain/library/provenance';
import { Dialog } from '../components/Dialog';
import { TagDialog } from './TagDialog';
import { ShareFileDialog } from './ShareFileDialog';
import { AddToProjectDialog } from './AddToProjectDialog';
import './dialogs.css';
import { generatedPageId } from '../wiki/GeneratedPage';

const BASIS_LABEL: Record<string, string> = {
  'open-licence': 'Open licence',
  'own-work': 'Own work',
  'author-permission': 'Authors’ permission',
  'institutional-licence': 'Institutional licence',
  'publisher-restricted': 'Publisher restricted',
  unknown: 'Unknown rights',
};

type TextInfo = NonNullable<WorkVersion['text']>;

/** Whether a file's text was read, with "Read again" after a failed reading (review M2-05). */
function TextState({ versionId, text, onRetry }: { versionId: Id; text: TextInfo; onRetry: () => void }) {
  if (text.state === 'pending') return <div className="small muted" data-text-state="pending">Reading the text…</div>;
  if (text.state === 'ready') {
    return (
      <div className="small muted" data-text-state="ready">
        Text read ({text.pages} {text.pages === 1 ? 'page' : 'pages'}{text.truncatedAfter !== null ? `; stopped after page ${text.truncatedAfter}` : ''}); searchable.
      </div>
    );
  }
  return (
    <div className="small" data-text-state="failed">
      <Pill tone="warn">Text not read</Pill> <span className="muted">{text.reason}</span>{' '}
      <button type="button" className="btn btn-sm" data-version={versionId} onClick={onRetry}>Read again</button>
    </div>
  );
}

/** Metadata, versions, grants, residency and actions for one paper. */
export function PaperDetails({ workId, compact }: { workId: Id; compact?: boolean }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [editKey, setEditKey] = useState<string | null>(null);
  const [tagText, setTagText] = useState('');
  const [dialog, setDialog] = useState<'export' | 'share' | 'add' | 'edit' | 'look-up' | 'tags' | null>(null);
  const canLookUp = useCapability('identifierLookup') && isRemote(core);
  const [takeOff, setTakeOff] = useState<{ id: Id; name: string } | null>(null);
  // Hooks before the early return: a paper can leave the projection while its details are open (moved to Trash).
  const pdfText = useCapability('pdfText');
  const ai = useCapability('ai');
  // The refusal of "Read again", under the version it concerns, for this paper only (review M3-06).
  const [retryError, setRetryError] = useState<{ workId: Id; versionId: Id; message: string } | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const wv = snap.works.find((w) => w.work.id === workId);
  const better = useMemo(() => (wv ? betterKey(wv.work, libraryKeys(core, snap)) : null), [core, snap, wv]);
  if (!wv) return <div className="details-panel muted">This paper is not available.</div>;
  const w = wv.work;
  const where = whereItLives(snap, wv);
  const personal = isPersonalWork(snap, wv);
  const status = wv.reader?.status ?? 'unread';
  const tags = w.tags.map((id) => ({ id, name: snap.tags.find((x) => x.id === id)?.name ?? id }));
  // The same rule as the core's (review M1-16).
  const keyValid = editKey !== null && /^[A-Za-z0-9_:.\-]+$/.test(editKey);

  return (
    <div className="details-panel" aria-label="Paper details">
      <div>
        <h2>{w.title}</h2>
        {w.metadataReview && (
          <div className="callout callout-warn small" role="note" style={{ marginTop: 6 }}>
            <span>
              {w.metadataReview === 'file-name' ? 'These details have not been checked: the title comes from the file name.' : 'These details were read from the PDF and have not been checked.'}{' '}
              <button type="button" className="link-btn" onClick={() => setDialog('edit')}>
                Check details
              </button>
            </span>
          </div>
        )}
        <div className="muted" style={{ marginTop: 4 }}>
          {w.authors.length ? authorsFull(w.authors) : w.editors?.length ? `${authorsFull(w.editors)} (${w.editors.length === 1 ? 'editor' : 'editors'})` : 'Authors not known'}
        </div>
        <div style={{ marginTop: 2 }}>
          {placeOf(w)}
          {placeOf(w) ? ', ' : ''}
          {yearLabel(w.year)}
          {w.entryType !== 'misc' && <span className="muted"> · {ENTRY_LABEL[knownType(w.entryType)]}</span>}
          {w.status !== 'published' && (
            <Pill tone="warn" title="Publication status is kept in exports">
              {w.status === 'unknown' ? 'Status not known' : STATUS_OPTIONS.find((s) => s.value === w.status)?.label}
            </Pill>
          )}
        </div>
        {personal && w.status !== 'unknown' && !isConfirmed(w) && (
          <div className="small muted" style={{ marginTop: 4 }}>
            {STATUS_OPTIONS.find((s) => s.value === w.status)?.label}: nobody has confirmed this yet.{' '}
            <button type="button" className="link-btn" onClick={() => void core.setPublicationStatus([w.id], null)}>Confirm status</button>
          </div>
        )}
        {(w.doi || w.arxiv) && (
          <div className="small muted mono" style={{ marginTop: 4 }}>
            {w.doi && <span>doi:{w.doi}</span>} {w.arxiv && <span>arXiv:{w.arxiv}</span>}
          </div>
        )}
        <Provenance w={w} />
      </div>

      <div className="row-wrap">
        <button type="button" className="btn btn-sm btn-primary" onClick={() => nav.openPaper(w.id, wv.reader?.lastPiece ?? undefined)}>
          <BookOpen size={13} aria-hidden /> Open
        </button>
        <button type="button" className="btn btn-sm" title="Its details, your marks and notes, and related papers on one page, made from your library." onClick={() => nav.open({ kind: 'wiki', pageId: generatedPageId({ kind: 'paper', id: w.id }) })}>
          <FileText size={13} aria-hidden /> Its page
        </button>
        {!personal && wv.projectIds.some((pid) => core.can('grant-file', { kind: 'project', id: pid })) && (
          <button type="button" className="btn btn-sm" onClick={() => setDialog('share')}>
            <Share2 size={13} aria-hidden /> Share file
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={() => setDialog('edit')}>
          <Pencil size={13} aria-hidden /> Edit details
        </button>
        {personal && canLookUp && (
          <button type="button" className="btn btn-sm" title="Complete the details from Crossref, arXiv and OpenAlex. You see first what would be sent." onClick={() => setDialog('look-up')}>
            <Globe size={13} aria-hidden /> Look up details…
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={() => setDialog('export')}>
          <FileOutput size={13} aria-hidden /> Export
        </button>
        <button type="button" className="btn btn-sm" onClick={() => setDialog('add')}>
          <FolderPlus size={13} aria-hidden /> Add to project
        </button>
      </div>

      <div>
        <div className="label">Citation key</div>
        {editKey === null ? (
          <div className="key-edit">
            <code>{w.citationKey || '(none: a key is proposed at export)'}</code>
            <button type="button" className="icon-btn" aria-label="Edit citation key" title="Edit citation key" onClick={() => setEditKey(w.citationKey)}>
              <Pencil size={12} />
            </button>
          </div>
        ) : (
          <form
            className="key-edit"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!keyValid) return;
              try {
                await core.updateWork(w.id, { citationKey: editKey! });
                setEditKey(null);
                setKeyError(null);
              } catch (err) {
                setKeyError(err instanceof Error ? err.message : 'The key could not be saved.');
              }
            }}
          >
            <input className="input mono" aria-label="Citation key" aria-invalid={!keyValid} value={editKey} onChange={(e) => setEditKey(e.target.value)} autoFocus style={{ width: 200 }} />
            <button type="submit" className="btn btn-sm" disabled={!keyValid}>
              Save
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setEditKey(null); setKeyError(null); }}>
              Cancel
            </button>
          </form>
        )}
        <div className="small muted" style={{ marginTop: 3 }}>
          Source: {w.keySource.replace('-', ' ')}
          {w.keyAliases.length > 0 && (
            <>
              {' · '}also resolves: {w.keyAliases.map((a) => <code key={a}>{a} </code>)}
            </>
          )}
        </div>
        {keyError && <div className="callout callout-warn small" role="alert">{keyError}</div>}
        {better && editKey === null && (
          <div className="small" style={{ marginTop: 3 }}>
            The details changed since this key was made. <code>{better}</code> fits them.{' '}
            <button type="button" className="link-btn" onClick={() => void core.updateWork(w.id, { citationKey: better }).catch((err: Error) => setKeyError(err.message))}>Use it</button>
            <span className="muted"> The present key goes on working.</span>
          </div>
        )}
        {editKey !== null && <div className="small muted">The old key stays as an alias, so documents already citing it still work.</div>}
      </div>

      <div className="grid-2" style={{ gap: 10 }}>
        <div>
          <div className="label">Reading status</div>
          <select className="select" aria-label="Reading status" value={status} onChange={(e) => void core.setReadingStatus([w.id], e.target.value as ReadingStatus)}>
            {(Object.keys(STATUS_LABEL) as ReadingStatus[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s].label}
              </option>
            ))}
          </select>
          {wv.reader && wv.reader.mode !== 'standard' && <div className="small muted">Mode: {wv.reader.mode.replace('pass', 'Pass ')}</div>}
          <ReadingHistory history={wv.reader?.history} />
        </div>
        <div>
          <div className="label">Where it lives</div>
          <div className="row small">
            {where.icon}
            {where.text}
          </div>
          {!personal && (
            <div className="row small muted" title={wv.sync.because}>
              <ResidencyIcon r={wv.sync.residency} /> {RESIDENCY_LABEL[wv.sync.residency]} · {wv.sync.because}
            </div>
          )}
        </div>
      </div>

      {!compact && personal && ai && isRemote(core) && <PaperAiRule core={core} work={w} />}

      <div>
        <div className="label">Projects and folders</div>
        {wv.projectIds.length === 0 ? (
          <span className="muted">Unfiled</span>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {wv.projectIds.map((pid) => {
              const cols = wv.collectionIds.map((c) => snap.collections.find((x) => x.id === c)).filter((c) => c && c.projectId === pid);
              return (
                <li key={pid}>
                  <button type="button" className="linklike" onClick={() => nav.open({ kind: 'project', projectId: pid })}>
                    {projectName(snap, pid)}
                  </button>
                  {cols.length > 0 && <span className="muted"> › {cols.map((c) => c!.name).join(', ')}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div>
        <div className="label">Tags</div>
        <div className="row-wrap">
          {tags.map((t) => (
            <span key={t.id} className="tag-chip">
              {t.name}
              <button type="button" className="tag-x" aria-label={`Remove the tag ${t.name}`} title="Remove from this paper" onClick={() => void core.removeTag([w.id], t.id)}>×</button>
            </span>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (tagText.trim()) void core.setTags([w.id], [tagText.trim()]);
              setTagText('');
            }}
          >
            <input className="input" style={{ height: 22, width: 110, fontSize: 12 }} placeholder="Add tag…" aria-label="Add tag" value={tagText} onChange={(e) => setTagText(e.target.value)} />
          </form>
          {personal && snap.tags.length > 0 && <button type="button" className="link-btn small" onClick={() => setDialog('tags')}>All tags…</button>}
        </div>
      </div>

      <div>
        <div className="label">Files</div>
        {wv.versions.length === 0 && <div className="muted">No file. Metadata and source link only.</div>}
        {!compact && personal && wv.versions.length === 0 && <AddPdf workId={workId} />}
        {wv.versions.map((v) => (
          <div key={v.version.id} className="version-row">
            <div className="grow">
              <div>
                {v.version.kind === 'supplement' ? 'Further file:' : 'PDF'} {v.version.label}
                <span className="muted small">
                  {' '}
                  · {v.version.sizeMb} MB · {v.version.pages ? `${v.version.pages} pp · ` : ''}
                  {shortDate(v.version.addedAt)}
                </span>
              </div>
              <div className="small" style={{ marginTop: 2 }}>
                {personal ? (
                  <span className="muted">On this computer only</span>
                ) : v.localOnly ? (
                  <span>
                    <Pill tone="warn">On this computer, not shared</Pill> <span className="muted">the only copy; share it to make it available to the group</span>
                  </span>
                ) : v.fileAvailable ? (
                  <span>
                    <Pill tone="ok">Shared file</Pill>{' '}
                    <span className="muted">
                      {v.grant ? `${BASIS_LABEL[v.grant.rightsBasis]}: ${v.grant.licence} · approved by ${memberName(snap, v.grant.approvedBy)}` : ''}
                    </span>
                  </span>
                ) : (
                  <span>
                    <Pill tone="muted">Not shared</Pill> <span className="muted">source link only</span>
                  </span>
                )}
              </div>
              {pdfText && v.version.text && <TextState versionId={v.version.id} text={v.version.text} onRetry={async () => {
                setRetryError(null);
                try {
                  await core.retryExtraction(v.version.id);
                } catch (e) {
                  // The real core's refusals are already shown as a notice; others are shown here.
                  if (!(e instanceof CoreError)) setRetryError({ workId, versionId: v.version.id, message: e instanceof Error ? e.message : 'The file could not be read again.' });
                }
              }} />}
              {isOtherFile(v.version) && <SaveCopy version={v.version} />}
              {!compact && personal && !isOtherFile(v.version) && <button type="button" className="link-btn small" onClick={() => setTakeOff({ id: v.version.id, name: v.version.label })}>Not this paper’s PDF?</button>}
              {retryError && retryError.workId === workId && retryError.versionId === v.version.id && <div className="small" role="alert">{retryError.message}</div>}
            </div>
            {!personal && v.fileAvailable && !v.localOnly && (
              <div className="row">
                {v.downloaded ? (
                  <button type="button" className="icon-btn" title="Remove local copy (stays on the server)" aria-label="Remove local copy" onClick={() => void core.evictVersion(v.version.id)}>
                    <X size={13} />
                  </button>
                ) : (
                  <button type="button" className="icon-btn" title="Keep a copy on this computer" aria-label="Download" onClick={() => void core.downloadVersion(v.version.id)}>
                    <Download size={13} />
                  </button>
                )}
                <span className="small muted">{v.downloaded ? 'On this computer' : 'On server'}</span>
              </div>
            )}
          </div>
        ))}
      </div>

      {!compact && w.abstract && (
        <div>
          <div className="label">Abstract</div>
          <p className="abstract">{w.abstract}</p>
        </div>
      )}
      {!compact && isRemote(core) && <PaperNotes core={core} workId={workId} rev={snap.rev} />}
      <div className="small muted">
        Added {shortDate(w.addedAt)} by {memberName(snap, w.addedBy)} · from {w.importedFrom}{w.citationCount != null ? ` · ${citationsLabel(w.citationCount)} citations` : ''}
      </div>

      {dialog === 'tags' && <TagDialog workIds={[]} onClose={() => setDialog(null)} />}
      {takeOff && <TakeOffDialog versionId={takeOff.id} title={w.title} onClose={() => setTakeOff(null)} />}
      {dialog === 'look-up' && <CheckDetailsDialog lookUp workIds={[w.id]} onClose={() => setDialog(null)} />}
      {dialog === 'edit' && <WorkDetailsDialog work={w} onClose={() => setDialog(null)} />}
      {dialog === 'export' && <ExportDialog workIds={[w.id]} onClose={() => setDialog(null)} />}
      {dialog === 'share' && <ShareFileDialog workId={w.id} onClose={() => setDialog(null)} />}
      {dialog === 'add' && <AddToProjectDialog workIds={[w.id]} onClose={() => setDialog(null)} />}
    </div>
  );
}

/** A PDF that was put on the wrong paper becomes a paper of its own (U-33). */
function TakeOffDialog({ versionId, title, onClose }: { versionId: Id; title: string; onClose: () => void }) {
  const core = useCore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      await core.takeOffPdf(versionId);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The PDF could not be taken off.');
      setBusy(false);
    }
  };
  return (
    <Dialog title="Take this PDF off" size="sm" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run()}>Take it off</button></>}>
      <p className="small">“{title || 'Untitled'}” stays without this file. The PDF becomes a paper of its own in the same projects and folders, with its details read from it, and takes along the highlights and notes made on its pages. Nothing is deleted.</p>
      <p className="small muted">Is it the PDF of a paper that is in your library already? Then select both papers afterwards and choose <em>Merge</em>.</p>
      {error && <p className="callout callout-warn small" role="alert">{error}</p>}
    </Dialog>
  );
}

const AI_RULE: Record<AiPrivacyMode, string> = {
  disabled: 'No AI for this paper', 'local-only': 'Only a model on this computer', 'lab-only': 'Also my institution’s server',
  'cloud-confirm': 'Also a cloud service, ask each time', 'cloud-allowed': 'Also a cloud service',
};

/** The reader's own rule for one paper (REQ-AI-04). It can widen only what the paper's state narrows. */
export function PaperAiRule({ core, work }: { core: Pick<RemoteCore, 'setPaperAiRule'>; work: { id: Id; aiPolicy?: AiPrivacyMode } & PublicState }) {
  const kept = keptByState(work);
  return (
    <div>
      <label className="label" htmlFor={`ai-rule-${work.id}`}>AI for this paper</label>
      <select id={`ai-rule-${work.id}`} className="select select-sm" value={work.aiPolicy ?? ''} onChange={(e) => void core.setPaperAiRule(work.id, (e.target.value || null) as AiPrivacyMode | null).catch(() => undefined)}>
        <option value="">{kept ? `Only a model on this computer: ${kept.replace(/^it is/, 'the paper is')}` : 'As in Settings and its projects'}</option>
        {(Object.keys(AI_RULE) as AiPrivacyMode[]).map((m) => <option key={m} value={m}>{AI_RULE[m]}</option>)}
      </select>
      <div className="field-hint">The strictest of this, your Settings and the rules of its projects applies.</div>
    </div>
  );
}

const NOTE_SHOWN = 2000;

/**
 * A paper's notes (D-55), such as Zotero's child notes, and where it was imported from (review M10-08). Notes are
 * text: shown as typed, never as markup, so a note's HTML from Zotero cannot run or load anything. Long notes are
 * shortened until asked. A paper whose item Zotero no longer has says so.
 */
export function PaperNotes({ core, workId, rev }: { core: Pick<RemoteCore, 'paperNotes' | 'paperSources'>; workId: Id; rev: number }) {
  const [state, setState] = useState<{ workId: Id; notes: PaperNote[]; sources: PaperSource[] } | null>(null);
  const [open, setOpen] = useState<Set<Id>>(new Set());
  useEffect(() => {
    let live = true;
    Promise.all([core.paperNotes(workId), core.paperSources(workId)]).then(
      ([notes, sources]) => { if (live) setState({ workId, notes, sources }); },
      () => { if (live) setState({ workId, notes: [], sources: [] }); },
    );
    return () => { live = false; };
  }, [core, workId, rev]);
  const current = state?.workId === workId ? state : null;
  const list = current?.notes ?? [];
  const removed = current?.sources.filter((s) => s.removedAtSource) ?? [];
  if (!list.length && !removed.length) return null;
  return (
    <section aria-label="Notes">
      {removed.map((s, i) => (
        <p key={i} className="small callout" style={{ margin: '0 0 8px' }}>
          Removed in Zotero ({s.library === 'group' ? 'a group library' : 'your library'}) on {shortDate(s.removedAtSource!)}. It stays here with its notes.
        </p>
      ))}
      {list.length > 0 && <div className="label">Notes</div>}
      {list.map((n) => {
        const long = n.body.length > NOTE_SHOWN && !open.has(n.id);
        return (
          <div key={n.id} className="small" style={{ marginBottom: 8 }}>
            <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{long ? `${n.body.slice(0, NOTE_SHOWN)}…` : n.body}</p>
            <div className="muted">
              {n.origin.kind === 'zotero' ? 'From Zotero' : 'Your note'} · {shortDate(n.createdAt)}
              {long && <> · <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen(new Set([...open, n.id]))}>Show all</button></>}
            </div>
          </div>
        );
      })}
    </section>
  );
}

const FIELD_LABEL: Record<SourcedField, string> = {
  title: 'Title', authors: 'Authors', year: 'Year', venue: 'Venue', entryType: 'Type', volume: 'Volume', number: 'Issue or number', pages: 'Pages', publisher: 'Publisher',
  series: 'Series', editors: 'Editors', doi: 'DOI', arxiv: 'arXiv', url: 'Link', abstract: 'Abstract',
};

/** Where each value came from (Run 4 W1): Zotero, the PDF, a lookup, a file or the person. Folded by default. */
function Provenance({ w }: { w: Work }) {
  const rows = SOURCED_FIELDS.map((f) => [f, sourceOf(w, f)] as const).filter(([f, s]) => s !== null && !(f === 'entryType' && w.entryType === 'misc'));
  if (!rows.length) return null;
  return (
    <details className="small" style={{ marginTop: 4 }} data-testid="provenance">
      <summary>Where these details came from</summary>
      <table className="table" aria-label="Where these details came from" style={{ width: 'auto', marginTop: 4 }}>
        <tbody>
          {rows.map(([f, s]) => (
            <tr key={f}><th scope="row">{FIELD_LABEL[f]}</th><td>{SOURCE_LABEL[s!.source]}{s!.known ? '' : ' (recorded for the paper as a whole)'}</td></tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
