import { useState } from 'react';
import type { WorkView } from '@researchbase/domain/client';
import { isMarkedRead } from '@researchbase/domain/policy/aiVisibility';
import { RELATIONS } from '@researchbase/domain/ai/pass3';
import type { AiFragment, NuggetLink, ReadingStatus } from '@researchbase/domain/types';
import { SectionTitle } from '../../components/bits';
import { useNav } from '../../nav';
import { useReader, useVisibleFragments } from '../context';
import { useGenerate } from '../useGenerate';
import { GenerateButton, GenerateSaid } from './AiItem';
import { clearDraft, getDraft, setDraft } from './drafts';
import { BothPassages, KeptLink, Proposals, RELATION, useChange } from './linkParts';

const KNOWN: Partial<Record<ReadingStatus, string>> = { read: 'You have read it.', reference: 'You saved it for reference.', reading: 'You are reading it.', skimmed: 'You did a first pass on it, no more.', stopped: 'You stopped reading it.' };

/** The paper beside the neighbours kept in Pass 1 (READ-PTWO-06): agrees, extends or contradicts, with a passage of each. */
export function Neighbours() {
  const r = useReader();
  const ids = r.reader.pass1.neighbours;
  const papers = ids.flatMap((id) => r.snap.works.find((w) => w.work.id === id && !w.group) ?? []);
  const links = r.snap.nuggetLinks.filter((l) => l.workId === r.wv.work.id && l.nuggetId === null);
  const proposed = useVisibleFragments((f) => f.kind === 'link' && f.meta?.nuggetId === undefined);
  const here = new Set(papers.map((w) => w.work.id));
  // One that is no neighbour any more keeps what was found about it.
  const others = [links.filter((l) => !here.has(l.target.id)), proposed.filter((f) => !here.has(String(f.meta?.targetId)))] as const;
  return (
    <section className="panel-section" aria-labelledby="p2-near">
      <SectionTitle id="p2-near">Beside its neighbours</SectionTitle>
      {papers.length === 0 && <p className="small muted">You kept no neighbour of this paper. Choose a few in Pass 1, under “Context in two rings”, to compare it with them here.</p>}
      {papers.map((w) => <Neighbour key={w.work.id} w={w} links={links.filter((l) => l.target.id === w.work.id)} proposed={proposed.filter((f) => f.meta?.targetId === w.work.id)} />)}
      {others[0].map((l) => <KeptLink key={l.id} l={l} />)}
      <Proposed all={others[1]} />
    </section>
  );
}

const Proposed = ({ all }: { all: AiFragment[] }) => (
  <Proposals all={all} what="comparison" take="Keep comparison" why={(f) => (f.checked ? null : 'Read both passages, then mark it as checked above.')}>{(f) => <BothPassages f={f} />}</Proposals>
);

function Neighbour({ w, links, proposed }: { w: WorkView; links: NuggetLink[]; proposed: AiFragment[] }) {
  const r = useReader();
  const nav = useNav();
  const g = useGenerate();
  const title = w.work.title || 'Untitled paper';
  const none = r.units.length > 0 && !r.units.some((u) => isMarkedRead(r.reader.pieces[u.id]));
  return (
    <div className="stack" role="group" aria-label={`Neighbour: ${title}`} style={{ marginBottom: 12 }}>
      <div>
        <button type="button" className="link-btn" onClick={() => nav.openPaper(w.work.id)}>{title}</button>
        <div className="small muted">{KNOWN[w.reader?.status ?? 'unread'] ?? 'You have not read it.'}</div>
      </div>
      {links.map((l) => <KeptLink key={l.id} l={l} />)}
      <Proposed all={proposed} />
      {r.canAsk({ kind: 'neighbour' }) && <div><GenerateButton label={`Compare with “${title.length > 40 ? `${title.slice(0, 40)}…` : title}”`} busy={g.busy === 'neighbour'} disabled={none} reason="Mark a section as read first" onClick={() => void g.run({ kind: 'neighbour', otherId: w.work.id })} /></div>}
      <GenerateSaid g={g} />
      <ByHand otherId={w.work.id} title={title} />
    </div>
  );
}

const FIELDS = ['relation', 'here', 'there'] as const;
type Typed = Record<(typeof FIELDS)[number], string>;

/** What is typed stays while the program runs, as the other drafts of the guide do. */
function ByHand({ otherId, title }: { otherId: string; title: string }) {
  const r = useReader();
  const change = useChange();
  const workId = r.wv.work.id;
  const key = (f: string) => `researchbase.compare.${workId}.${otherId}.${f}`;
  const drafts = () => Object.fromEntries(FIELDS.map((f) => [f, getDraft(key(f))])) as Typed;
  const [typed, setTyped] = useState(drafts);
  const [begun] = useState(() => !!(typed.here || typed.there));
  const set = (f: (typeof FIELDS)[number], v: string) => { setDraft(key(f), v); setTyped(drafts()); };
  const { here, there } = typed;
  const relation = RELATIONS.work.find((x) => x === typed.relation);
  return (
    <details open={begun}>
      <summary className="small">Compare them yourself</summary>
      <form
        className="stack" aria-label={`Compare with ${title}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!relation) return;
          void change.run(() => r.core.compareWith({ workId, versionId: r.versionId, otherId, relation, here, there, remark: '' })).then((ok) => { if (ok) { for (const f of FIELDS) clearDraft(key(f)); setTyped(drafts()); } });
        }}
      >
        <select className="select select-sm" aria-label="How this paper is related to it" value={relation ?? ''} onChange={(e) => set('relation', e.target.value)}>
          <option value="">This paper…</option>
          {RELATIONS.work.map((x) => <option key={x} value={x}>{RELATION[x]} it</option>)}
        </select>
        <textarea className="textarea" rows={2} aria-label="Passage of this paper" placeholder="A passage of this paper" maxLength={5_000} value={here} onChange={(e) => set('here', e.target.value)} />
        <textarea className="textarea" rows={2} aria-label="Passage of the other paper" placeholder="A passage of the other paper" maxLength={5_000} value={there} onChange={(e) => set('there', e.target.value)} />
        <button type="submit" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!relation || !here.trim() || !there.trim()}>Add comparison</button>
        {change.problem}
      </form>
    </details>
  );
}
