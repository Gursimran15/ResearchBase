import { useState, type ReactNode } from 'react';
import { Link2 } from 'lucide-react';
import { RELATIONS } from '@researchbase/domain/ai/pass3';
import type { AiFragment, NuggetLink } from '@researchbase/domain/types';
import { plural } from '../../format';
import { useNav } from '../../nav';
import { useReader } from '../context';
import { DraftLine } from '../useDraft';
import { AiItem, QuoteButton } from './AiItem';

// What Pass 2 and Pass 3 share: proposals to decide on, and links with a passage from each side.
export const RELATION: Record<NuggetLink['relation'], string> = { fits: 'fits into', changes: 'changes', agrees: 'agrees with', extends: 'extends', contradicts: 'contradicts' };
const said = (e: unknown) => (e instanceof Error ? e.message : 'This could not be saved.');

/** Runs a change to the library and says why it was refused, where it was asked for. */
export function useChange(): { run: (f: () => Promise<unknown>) => Promise<boolean>; problem: ReactNode } {
  const [why, setWhy] = useState('');
  const run = async (f: () => Promise<unknown>) => {
    setWhy('');
    try {
      await f();
      return true;
    } catch (e) {
      setWhy(said(e));
      return false;
    }
  };
  return { run, problem: why ? <p className="callout callout-warn small" role="alert">{why}</p> : null };
}

/** Which model worded it, until the reader writes it anew. */
export const Worded = ({ by }: { by: string | undefined }) => (by ? <span className="pill" title={`In the words of ${by}. Edit it to make them yours.`}>in a model’s words</span> : null);

/** Proposals not decided yet, and below them those the reader refused: these are not proposed again. */
export function Proposals({ all, what, take, why, children }: { all: AiFragment[]; what: string; take: string; why?: (f: AiFragment) => string | null; children?: (f: AiFragment) => ReactNode }) {
  const r = useReader();
  const change = useChange();
  const open = all.filter((f) => f.decision === null);
  const refused = all.filter((f) => f.decision === 'rejected');
  const item = (f: AiFragment) => {
    const not = why?.(f) ?? null;
    return (
      <AiItem key={f.id} f={f}>
        {children?.(f)}
        <div className="row-wrap">
          {not && <span className="small muted">{not}</span>}
          <span className="spacer" />
          <button type="button" className="btn btn-sm" disabled={not !== null} onClick={() => void change.run(() => r.core.decideFragment(f.id, 'accepted'))}>{take}</button>
          {f.decision === null && <button type="button" className="btn btn-sm btn-ghost" onClick={() => void change.run(() => r.core.decideFragment(f.id, 'rejected'))}>Discard</button>}
        </div>
      </AiItem>
    );
  };
  return (
    <>
      {change.problem}
      {open.length > 0 && <div className="small strong">Proposed</div>}
      {open.map(item)}
      {refused.length > 0 && (
        <details>
          <summary className="small">{plural(refused.length, `discarded ${what}`)}, not proposed again</summary>
          {refused.map(item)}
        </details>
      )}
    </>
  );
}

const nameOf = (r: ReturnType<typeof useReader>, t: NuggetLink['target']): string | undefined =>
  t.kind === 'project' ? r.snap.projects.find((p) => p.id === t.id)?.name : r.snap.works.find((w) => w.work.id === t.id)?.work.title;

function Remark({ l }: { l: NuggetLink }) {
  const r = useReader();
  return <DraftLine className="input input-sm" aria-label="Your remark on this link" placeholder="Your remark (optional)" saved={l.remark} save={(remark) => r.core.saveLink({ id: l.id, nuggetId: l.nuggetId, target: l.target, relation: l.relation, there: l.there, remark })} />;
}

/** A link the reader made or took over: both passages, how they are related, and a remark. All but the passages can be changed. */
export function KeptLink({ l }: { l: NuggetLink }) {
  const r = useReader();
  const nav = useNav();
  const change = useChange();
  const name = nameOf(r, l.target);
  const shown = name === undefined ? 'something no longer here' : name || 'Untitled paper';
  const { here } = l;
  return (
    <div className="own-block" role="group" aria-label={`Link to “${shown}”`}>
      <div className="row-wrap">
        <span className="grow">
          {l.nuggetId === null ? 'This paper' : `“${r.snap.nuggets.find((n) => n.id === l.nuggetId)?.text ?? 'A nugget'}”`} <strong>{RELATION[l.relation]}</strong>{' '}
          {name !== undefined && l.target.kind === 'work' ? <button type="button" className="link-btn" onClick={() => nav.openPaper(l.target.id)}>{shown}</button> : shown}
        </span>
        <button type="button" className="link-btn small" onClick={() => void change.run(() => r.core.removeLink(l.id))} aria-label={`Remove the link to “${name ?? ''}”`}>Remove</button>
      </div>
      {l.text && <div className="small">{l.text} {l.saidOf && <span className="muted">(written for “{RELATION[l.saidOf]}”)</span>} <Worded by={l.model} /></div>}
      {here && <div className="small"><span className="muted">This paper:</span> <QuoteButton pieceId="" text={here.text} verified={!!here.at} at={here.at && (here.at.versionId === r.versionId ? here.at : null)} /></div>}
      {l.there && (
        <blockquote className="small muted">
          “{l.there}”{l.thereAt ? ` (p. ${l.thereAt.page} of the other paper)` : here ? ' (not found in a text of the other paper)' : ''}
        </blockquote>
      )}
      <label className="row small">
        Relation
        <select className="select select-sm" style={{ width: 'auto' }} aria-label={`Relation to “${shown}”`} value={l.relation} onChange={(e) => void change.run(() => r.core.changeRelation(l.id, e.target.value as NuggetLink['relation']))}>
          {RELATIONS[l.target.kind].map((x) => <option key={x} value={x}>{RELATION[x]}</option>)}
        </select>
      </label>
      <Remark l={l} />
      {change.problem}
    </div>
  );
}

/** Both sides of a proposed link. The passage of this paper is the nugget's, or stands with the proposal itself. */
export function BothPassages({ f }: { f: AiFragment }) {
  const r = useReader();
  const m = f.meta ?? {};
  const n = r.snap.nuggets.find((x) => x.id === m.nuggetId);
  return (
    <div className="stack small">
      <div><Link2 size={13} aria-hidden /> <strong>{RELATION[m.relation as NuggetLink['relation']] ?? String(m.relation)}</strong> {String(m.targetName ?? '')}</div>
      {n && <div><span className="muted">This paper:</span> {n.quote ? <QuoteButton pieceId={n.pieceId} text={n.quote} verified at={n.at ? (n.versionId && n.versionId !== r.versionId ? null : n.at) : undefined} /> : n.text}</div>}
      {m.there && <div><span className="muted">{m.targetKind === 'project' ? 'Your project:' : m.nuggetId === undefined ? `The other paper${m.therePage === undefined ? ', from its abstract' : `, p. ${m.therePage}`}:` : 'What you have about the other paper:'}</span> <blockquote>“{String(m.there)}”</blockquote></div>}
    </div>
  );
}
