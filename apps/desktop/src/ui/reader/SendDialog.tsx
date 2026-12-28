import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AiPreview, AiRequest, AiResult } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { Dialog } from '../components/Dialog';
import { plural } from '../format';
import { isUnshown, notesGoAlong, setNotesGoAlong, setUnshown } from './aiPrefs';

interface How { always?: true | 'elsewhere'; note?: string; what?: string; waiting?: string }
type Ready = Extract<AiPreview, { ok: true }>;
type Prepare<R> = (request: R, scope?: Ready['scope'], notes?: boolean) => Promise<AiPreview>;
/** A request that was not sent because the reader did not want it: nothing to report. */
export const NOT_SENT: AiResult = { ok: false, reason: '' };

const WHERE = {
  local: (p: Ready) => <>It stays on this computer: <strong>{p.model}</strong> at {p.host}.</>,
  lab: (p: Ready) => <>It goes to the server of your institution: <strong>{p.model}</strong> at {p.host}.</>,
  cloud: (p: Ready) => <><strong>It leaves this computer</strong> and goes to a cloud service: <strong>{p.model}</strong> at {p.host}. What that service keeps is decided by its terms. <strong>If it charges for use, this request costs money:</strong> about {p.tokens.toLocaleString('en')} tokens, billed to the account of the key, and its answer is billed too and can be longer.</>,
} as const;

/**
 * Every request to a model passes here (REQ-AI-02): the core says exactly what would be sent, the reader sees it, can
 * choose another part of the paper, and sends it or not. Where a rule asks for confirmation the question is always
 * asked; elsewhere the reader may choose not to see it each time.
 */
export function useAiSender(core: RemoteCore | null, workId: Id, versionId: Id | null): { send: (r: AiRequest) => Promise<AiResult>; shown: ReactNode } {
  const prepare = useMemo<Prepare<AiRequest> | null>(() => (core && versionId ? (request, ...more) => core.prepareAi(workId, versionId, request, ...more) : null), [core, workId, versionId]);
  return useSender(core, prepare);
}

/**
 * The same way for whatever is prepared: `prepare` stays the same as long as it is about the same thing. With `always` the
 * request is shown first whatever the reader chose for single questions; with 'elsewhere' where it would leave this computer,
 * since it holds what they wrote about many papers (review M38-05). `note` stands above it, and `waiting` while it runs.
 */
export function useSender<R>(core: RemoteCore | null, prepare: Prepare<R> | null, how: How = {}): { send: (r: R) => Promise<AiResult>; shown: ReactNode } {
  const [asking, setAsking] = useState<{ preview: Ready; always: boolean; why?: string; again: (scope: Ready['scope'], notes?: boolean) => Promise<AiPreview>; answer: (go: boolean, p: Ready) => void } | null>(null);
  const [running, setRunning] = useState<{ id: Id; model: string } | null>(null);
  const open = useRef<{ id: Id | null; refuse: (() => void) | null }>({ id: null, refuse: null });

  // The paper was closed or another version opened: what was asked about it is not sent, and not waited for.
  useEffect(() => () => {
    open.current.refuse?.();
    if (open.current.id) core?.cancelAi(open.current.id);
    open.current = { id: null, refuse: null };
    setAsking(null);
    setRunning(null);
  }, [core, prepare]);

  const send = useCallback(async (request: R): Promise<AiResult> => {
    if (!core || !prepare) return { ok: false, reason: 'The paper is still being opened.' };
    try {
      let preview = await (notesGoAlong() ? prepare(request) : prepare(request, undefined, false));
      let why: string | undefined;
      if (!preview.ok && preview.notes) {
        // Only with what the reader wrote about other papers can it be asked at all: that is said, and is for them to decide (review M36-03).
        why = preview.reason;
        preview = await prepare(request, undefined, true);
      }
      if (!preview.ok) return preview;
      const always = how.always === true || (how.always === 'elsewhere' && preview.place !== 'local');
      const asked = !!why || preview.confirm || always || !isUnshown(preview.place);
      if (asked) {
        const first = preview;
        const { go, p } = await new Promise<{ go: boolean; p: Ready }>((done) => {
          const answer = (yes: boolean, chosen: Ready) => { open.current.refuse = null; setAsking(null); done({ go: yes, p: chosen }); };
          open.current.refuse = () => answer(false, first);
          setAsking({ preview: first, always, ...(why ? { why } : {}), again: (scope, ...notes) => prepare(request, scope, ...notes), answer });
        });
        if (!go) {
          core.cancelAi(p.id);
          return NOT_SENT;
        }
        preview = p;
      }
      open.current.id = preview.id;
      setRunning({ id: preview.id, model: preview.model });
      try {
        // Confirmed only by the reader's own click: by their standing choice alone it goes where no rule asks (review M32-05).
        return await core.sendAi(preview.id, asked);
      } finally {
        if (open.current.id === preview.id) open.current.id = null;
        setRunning((r) => (r?.id === preview.id ? null : r));
      }
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : 'The request failed.' };
    }
  }, [core, prepare, how.always]);

  const shown = (
    <>
      {running && core && (
        <div className="ai-running small" role="status">
          <span className="grow">{running.model} is answering. {how.waiting ?? 'Its answer appears once it was checked against the paper.'}</span>
          <button type="button" className="btn btn-sm" onClick={() => core.cancelAi(running.id)}>Stop</button>
        </div>
      )}
      {asking && core && <SendDialog core={core} {...asking} {...(how.note ? { note: how.note } : {})} {...(how.what ? { what: how.what } : {})} />}
    </>
  );
  return { send, shown };
}

export function SendDialog({ core, preview, always: alwaysShown = false, why, note, what = 'What of the paper goes with it', again, answer }: { core: RemoteCore; preview: Ready; always?: boolean; why?: string; note?: string; what?: string; again: (scope: Ready['scope'], notes?: boolean) => Promise<AiPreview>; answer: (go: boolean, p: Ready) => void }) {
  const [p, setP] = useState(preview);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [always, setAlways] = useState(false);
  /** What the reader wished for the notes; unsaid, it is as the request was prepared. */
  const [wish, setWish] = useState<boolean>();
  const withNotes = wish ?? !!p.notes?.sent;
  // Without this dialog there is no place to say no: the standing choice says it (review M34-04).
  const aboutNotes = p.place === 'local' && !!p.notes?.papers;
  const choose = async (scope: Ready['scope'], notes = p.notes ? withNotes : undefined) => {
    setBusy(true);
    setProblem('');
    try {
      const next = await again(scope, ...(notes === undefined ? [] : [notes]));
      if (next.ok) {
        setWish(notes);
        core.cancelAi(p.id);
        setP(next);
      } else setProblem(next.reason);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'This part could not be prepared.');
    }
    setBusy(false);
  };
  return (
    <Dialog
      title="Before it is sent"
      size="lg"
      onClose={() => answer(false, p)}
      footer={
        <>
          {!p.confirm && !why && !alwaysShown && (
            <label className="row small grow" style={{ gap: 8 }}>
              <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} /> Send without showing it, while it {p.place === 'local' ? 'stays on this computer' : p.place === 'lab' ? 'goes to my institution' : 'may go to a cloud service'}{aboutNotes && (withNotes ? ', with what I wrote about related papers' : ', without what I wrote about related papers')}
            </label>
          )}
          <button type="button" className="btn" onClick={() => answer(false, p)}>Do not send</button>
          <button type="button" className="btn btn-primary" data-autofocus disabled={busy} onClick={() => { if (always) { setUnshown(p.place); if (aboutNotes) setNotesGoAlong(withNotes); } answer(true, p); }}>Send to {p.model}</button>
        </>
      }
    >
      <div className="stack">
        <p>{WHERE[p.place](p)}</p>
        {note && <p className="callout small">{note}</p>}
        {why && <p className="callout callout-warn small">{why} So it can be asked only with what you wrote about other papers. It stands below, and goes only if you send it.</p>}
        {p.scopes.length > 1 ? (
          <fieldset className="stack" style={{ gap: 4 }}>
            <legend>{what}</legend>
            {p.scopes.map((s) => (
              <label key={s.id} className="check">
                <input type="radio" name="ai-scope" checked={s.id === p.scope} disabled={busy} onChange={() => void choose(s.id)} /> {s.label}
              </label>
            ))}
          </fieldset>
        ) : <p>{what}: {p.scopes[0]?.label}.</p>}
        {p.notes && (
          <div>
            {p.notes.papers > 0 && (
              <label className="check">
                <input type="checkbox" checked={withNotes} disabled={busy} onChange={(e) => void choose(p.scope, e.target.checked)} /> Also what you wrote about {plural(p.notes.papers, 'related paper')}
              </label>
            )}
            {withNotes && p.notes.sent < p.notes.papers && <p className="small muted">{p.notes.sent ? `There is room for your notes about ${p.notes.sent} of them.` : 'There is no room for your notes about any of them.'}</p>}
            {p.notes.kept > 0 && <p className="small muted">Your notes about {plural(p.notes.kept, 'related paper')} stay here: a rule of the paper or its project does not let them go there.</p>}
          </div>
        )}
        {p.talk && (
          <p className="callout callout-warn small">
            {p.talk.left > 0 && <>There is no room for {plural(p.talk.left, 'earlier question')} of this conversation. </>}
            {p.talk.kept > 0 && <>{plural(p.talk.kept, 'earlier question')} of this conversation {p.talk.kept === 1 ? 'stays' : 'stay'} here, with the answers: they were made with your notes about another paper, whose rule does not let them go there.</>}
          </p>
        )}
        {(p.left.length > 0 || p.cut.length > 0) && (
          <p className="callout callout-warn small">
            Not everything fits into one request. How much the model takes is set in Settings › AI and privacy.
            {p.cut.length > 0 && <> Only the beginning goes: {p.cut.join(', ')}.</>}
            {p.left.length > 0 && <> Left out: {p.left.join(', ')}.</>}
          </p>
        )}
        {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
        {p.picture && (
          <figure className="ai-picture">
            <img src={`data:image/png;base64,${p.picture.data}`} alt="The marked part of the page, as it is sent" />
            <figcaption className="small muted">This picture goes with it, {p.picture.width} × {p.picture.height} points.</figcaption>
          </figure>
        )}
        <details open={p.place !== 'local'}>
          <summary>Exactly this, about {plural(p.tokens, 'token')}</summary>
          <div className="ai-sent" tabIndex={0} role="region" aria-label="The text that is sent">
            {p.messages.map((m, i) => (
              <div key={i}>
                <div className="small muted">{m.role === 'system' ? 'Instructions' : 'Request'}</div>
                <pre>{m.content}</pre>
              </div>
            ))}
          </div>
        </details>
        <p className="small muted">Nothing of your library or your notes goes with it except what is shown here.</p>
      </div>
    </Dialog>
  );
}
