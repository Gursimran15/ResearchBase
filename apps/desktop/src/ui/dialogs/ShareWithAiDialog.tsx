import { useEffect, useState } from 'react';
import { GRANT_PARTS, modeWords, PART_WORDS, type AiGrant, type GrantPart } from '@researchbase/domain/ai/grants';
import { isPublic } from '@researchbase/domain/ai/privacy';
import type { ServingState, ShareResult } from '@researchbase/domain/client';
import type { Id, PublicationStatus, Work } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { Dialog } from '../components/Dialog';
import { useSnap } from '../core';
import { plural } from '../format';

type ShareCore = Pick<RemoteCore, 'shareWithAi' | 'servingState' | 'setServing'>;

/** What the consent says, here and in Settings › AI applications: no application's name is presented as verified (plan M1.5). */
export const SHARE_CONSENT = 'Any program on this computer that holds the connection’s token, such as Claude Desktop with ResearchBase’s extension, can read what you share, while ResearchBase is open and sharing is on. What such an application reads goes to its provider (for Claude Desktop, Anthropic; for ChatGPT, OpenAI) under your plan’s terms, and ResearchBase cannot limit what it does with it. ResearchBase does not check which application connects. Nothing is written to your library, and you can revoke this at any time.';

/**
 * *Share with AI applications…* on papers, a project or a folder (ADR 0057, REQ-AI-14). Sharing never changes a paper's
 * status or rules; a rule a grant cannot override is said, with the papers it keeps.
 */
export function ShareWithAiDialog({ core, target, ids, name, onClose }: { core: ShareCore; target: AiGrant['target']; ids: Id[]; /** The project's or folder's name; for papers, unused. */ name?: string; onClose: () => void }) {
  const snap = useSnap();
  const [parts, setParts] = useState<ReadonlySet<GrantPart>>(new Set(['details', 'abstract', 'text']));
  const [until, setUntil] = useState<AiGrant['until']>('revoked');
  // Papers whose status nobody confirmed as public: each unpublished paper, each under review and each of unknown
  // status by its own tick (review R5-3-02; the owner's decision D-146); papers said to be published, accepted or a
  // preprint but not confirmed, together by one tick.
  const [confirmUnconfirmed, setConfirmUnconfirmed] = useState(false);
  const [confirmEach, setConfirmEach] = useState<ReadonlySet<Id>>(new Set());
  const [turnAiOn, setTurnAiOn] = useState(true);
  const [serving, setServing] = useState<ServingState | null>(null);
  const [turnOn, setTurnOn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState<ShareResult | null>(null);
  useEffect(() => { void core.servingState().then(setServing, () => {}); }, [core]);
  const works = target === 'paper' ? ids.map((id) => snap.works.find((w) => w.work.id === id)?.work).filter((w): w is NonNullable<typeof w> => !!w) : [];
  const unconfirmed = works.filter((w) => !isPublic(w));
  const each = unconfirmed.filter((w) => ONE_BY_ONE.includes(w.status));
  const together = unconfirmed.filter((w) => !ONE_BY_ONE.includes(w.status));
  const confirm = [...(confirmUnconfirmed ? together : []), ...each.filter((w) => confirmEach.has(w.id))].map((w) => ({ id: w.id, status: w.status }));
  const aiOff = !snap.settings.aiEnabled || snap.settings.aiMode === 'disabled';
  const what = target === 'paper' ? (works.length === 1 ? `“${works[0]!.title || 'Untitled'}”` : plural(works.length, 'paper')) : target === 'project' ? `the project “${name ?? ''}” and its papers, now and later` : `the folder “${name ?? ''}”, its subfolders and their papers, now and later`;

  const share = async () => {
    setBusy(true);
    setProblem('');
    try {
      // AI is turned on by the core, after something was shared, with "local only" and nothing wider (review R5-3-01).
      const r = await core.shareWithAi({ target, ids, parts: GRANT_PARTS.filter((p) => parts.has(p)), until, confirm, ...(aiOff && turnAiOn ? { turnAiOn: true } : {}) });
      if (r.made && turnOn && serving?.available && !serving.on) await core.setServing(true);
      setDone(r);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Dialog title="Shared with AI applications" onClose={onClose} footer={<button type="button" className="btn btn-primary" onClick={onClose}>Done</button>}>
        <p className="small" role="status">{done.made ? `Shared: ${what}. ${until === 'session' ? 'Until sharing stops or ResearchBase quits.' : 'Until you revoke it in Settings › AI applications.'}` : 'Nothing was shared, and nothing was changed.'}{done.aiTurnedOn ? ' AI features are on now, with “Local only”.' : ''}</p>
        {done.refused.length > 0 && (
          <div className="callout callout-warn small" role="note">
            <p style={{ marginTop: 0 }}>{plural(done.refused.length, 'paper')} {done.refused.length === 1 ? 'stays' : 'stay'} unreadable to AI applications:</p>
            <ul aria-label="Papers that stay unreadable" style={{ maxHeight: 220, overflow: 'auto', margin: 0 }}>{done.refused.map((r) => <li key={r.id}><strong>{r.title || 'Untitled'}</strong>: {r.why}</li>)}</ul>
          </div>
        )}
      </Dialog>
    );
  }
  return (
    <Dialog
      title="Share with AI applications"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" data-why="label" disabled={busy || !ids.length} onClick={() => void share()}>{ids.length ? 'Share' : 'Choose what to share'}</button>
        </>
      }
    >
      <p className="small">Lets an AI application on this computer, such as Claude Desktop, read {what}.</p>
      <fieldset className="stack">
        <legend className="small"><strong>What it may read</strong></legend>
        {GRANT_PARTS.map((p) => (
          <label key={p} className="check">
            <input type="checkbox" checked={parts.has(p)} disabled={p === 'details'} onChange={(e) => setParts((s) => { const n = new Set(s); if (e.target.checked) n.add(p); else n.delete(p); return n; })} />
            <span>{PART_WORDS[p]}{p === 'passages' || p === 'notes' ? <span className="muted"> · not shared unless ticked</span> : null}</span>
          </label>
        ))}
        <p className="small muted" style={{ margin: 0 }}>In a paper read with Pass 2, only the parts you marked as read are given, whatever is ticked here. Images of pages are not given.</p>
      </fieldset>
      <fieldset className="stack" role="radiogroup" aria-label="For how long">
        <legend className="small"><strong>For how long</strong></legend>
        <label className="check"><input type="radio" name="share-until" checked={until === 'revoked'} onChange={() => setUntil('revoked')} /> <span>Until I revoke it</span></label>
        <label className="check"><input type="radio" name="share-until" checked={until === 'session'} onChange={() => setUntil('session')} /> <span>Only until sharing stops or ResearchBase quits</span></label>
      </fieldset>
      {unconfirmed.length > 0 && (
        <fieldset className="stack callout small">
          <legend><strong>{unconfirmed.length === 1 ? 'A paper whose status nobody confirmed as public' : `${plural(unconfirmed.length, 'paper')} whose status nobody confirmed as public`}</strong></legend>
          <p style={{ margin: 0 }}>Each is shared only if you confirm it here. Its status stays as it is; if it changes, sharing it stops until you confirm again.</p>
          {together.length > 0 && (
            <>
              <ul aria-label="Papers of unconfirmed status" style={{ maxHeight: 160, overflow: 'auto', margin: 0 }}>{together.map((w) => <li key={w.id}>{w.title || 'Untitled'} <span className="muted">({statusWords(w)})</span></li>)}</ul>
              <label className="check"><input type="checkbox" checked={confirmUnconfirmed} onChange={(e) => setConfirmUnconfirmed(e.target.checked)} /> <span>Share {together.length === 1 ? 'this paper' : `these ${plural(together.length, 'paper')}`}, whose status is not confirmed</span></label>
            </>
          )}
          {each.map((w) => (
            <label key={w.id} className="check">
              <input type="checkbox" checked={confirmEach.has(w.id)} onChange={(e) => setConfirmEach((s) => { const n = new Set(s); if (e.target.checked) n.add(w.id); else n.delete(w.id); return n; })} />
              <span>Share “{w.title || 'Untitled'}”, {w.status === 'unknown' ? <>whose status is <strong>not known</strong></> : <>which is <strong>{w.status === 'unpublished' ? 'unpublished' : 'under review'}</strong></>}</span>
            </label>
          ))}
        </fieldset>
      )}
      {target !== 'paper' && <p className="small muted">Papers whose status nobody confirmed as public stay unreadable here: share them by themselves. A project’s or a paper’s rule that keeps it on this computer is never overridden.</p>}
      {aiOff && (
        <div className="callout small" role="note">
          <p style={{ margin: 0 }}>AI features are off in ResearchBase, so nothing shared can be read until they are on.</p>
          <label className="check"><input type="checkbox" checked={turnAiOn} onChange={(e) => setTurnAiOn(e.target.checked)} /> <span>Turn on AI features, with “Local only”, once something is shared. ResearchBase’s own AI may then use a model on this computer only{snap.settings.aiMode !== 'disabled' && snap.settings.aiMode !== 'local-only' ? `, instead of “${modeWords(snap.settings.aiMode)}”, kept from before` : ''}; other settings stay as they are.</span></label>
        </div>
      )}
      {serving?.available && !serving.on && (
        <label className="check small"><input type="checkbox" checked={turnOn} onChange={(e) => setTurnOn(e.target.checked)} /> <span>Also turn on sharing with AI applications on this computer</span></label>
      )}
      <p className="small muted">{SHARE_CONSENT}</p>
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
    </Dialog>
  );
}

/** Statuses a paper is confirmed for by its own tick, never with others (review R5-3-02, D-146). */
const ONE_BY_ONE: readonly PublicationStatus[] = ['unpublished', 'under-review', 'unknown'];
const STATUS_WORDS: Record<PublicationStatus, string> = { published: 'published', accepted: 'accepted', preprint: 'preprint', 'under-review': 'under review', unpublished: 'unpublished', unknown: 'status not known' };
/** A paper's status in words, and whether anyone confirmed it. */
function statusWords(w: Pick<Work, 'status' | 'statusConfirmed'>): string {
  return w.status === 'unknown' ? STATUS_WORDS.unknown : `${STATUS_WORDS[w.status]}, not confirmed`;
}
