import { useState, type ReactNode } from 'react';
import { WhyNot } from '../../components/WhyNot';
import { Lightbulb, Sparkles } from 'lucide-react';
import { digest, fitsWording, RELATIONS } from '@researchbase/domain/ai/pass3';
import type { AiFragment, Id, Nugget, NuggetLink } from '@researchbase/domain/types';
import { SectionTitle } from '../../components/bits';
import { plural } from '../../format';
import { useNav } from '../../nav';
import { useReader, useVisibleFragments } from '../context';
import { DraftArea, DraftProblem, useDraft } from '../useDraft';
import { useGenerate } from '../useGenerate';
import { AiItem, GenerateButton, GenerateSaid, LabelsMean, QuoteButton } from './AiItem';
import { HandoutDialog } from './HandoutDialog';
import { BothPassages, KeptLink, Proposals, RELATION, useChange, Worded } from './linkParts';

const KIND: Record<Nugget['kind'], string> = { claim: 'Claim', method: 'Method', idea: 'Idea' };
const KINDS = Object.keys(KIND) as Nugget['kind'][];
const COMPARED = [
  { list: 'left-out', field: 'leftOut', said: 'You left out' },
  { list: 'added', field: 'added', said: 'You added (not in the paper)' },
  { list: 'not-challenged', field: 'notChallenged', said: 'Not challenged' },
] as const;
/** Pass 3 (READ-PTHR-01 to 09): rebuild first, then compare, then nuggets, links, open problems and a handout. Every step can be done by hand. */
export function Pass3Guide() {
  // Another paper is another draft: nothing typed for one can be saved for the other.
  return <Guide key={useReader().wv.work.id} />;
}

function Guide() {
  const r = useReader();
  const g = useGenerate();
  const p3 = r.reader.pass3;
  const id = r.wv.work.id;
  const draft = useDraft(p3.rebuild, (rebuild) => r.core.updatePass3(id, { rebuild }));
  const text = draft.text;
  const hints = useVisibleFragments((f) => f.kind === 'rebuild-hint');
  const compare = useVisibleFragments((f) => f.kind === 'rebuild-compare');
  const kept = r.snap.nuggets.filter((n) => n.workId === id);
  const ask = (kind: 'rebuild-hint' | 'rebuild-compare' | 'nuggets' | 'links' | 'open-problems' | 'handout') => void g.run({ kind });
  const cut = compare.some((f) => f.meta?.cut === true);
  const earlier = compare.some((f) => typeof f.meta?.of === 'string' && f.meta.of !== digest(p3.rebuild.trim()));

  return (
    <div className="guide">
      {r.aiOn && <LabelsMean />}
      <section className="panel-section" aria-labelledby="p3-rebuild">
        <SectionTitle id="p3-rebuild">1 · Rebuild it yourself</SectionTitle>
        <p className="small muted">Hide the paper and write the argument from memory: the problem, the idea, how it is shown, what is assumed. {r.aiOn ? 'Hints are given one at a time and only when you ask.' : ''}</p>
        <label className="check small">
          <input type="checkbox" checked={r.hidePaper} onChange={(e) => r.setHidePaper(e.target.checked)} />
          Hide the paper while I write
        </label>
        <textarea className="textarea" rows={8} aria-labelledby="p3-rebuild" value={text} readOnly={p3.rebuildFinished} maxLength={50_000} onChange={(e) => draft.set(e.target.value)} onBlur={() => void draft.flush()} placeholder="Write the argument from memory…" />
        <DraftProblem why={draft.problem} />
        <div className="row-wrap" style={{ marginTop: 6 }}>
          {!p3.rebuildFinished ? (
            <>
              {r.canAsk({ kind: 'rebuild-hint' }) && (
                <button
                  type="button" className="btn btn-sm btn-ghost" disabled={!!g.busy}
                  onClick={async () => {
                    // The hint is about what stands here now.
                    await draft.flush();
                    ask('rebuild-hint');
                  }}
                >
                  <Lightbulb size={13} aria-hidden /> I am stuck: one hint
                </button>
              )}
              {p3.hintsUsed > 0 && <span className="small muted">{plural(p3.hintsUsed, 'hint')} used</span>}
              <span className="spacer" />
              <WhyNot when={text.trim().length < 20} id="why-passguide-72">{'Write at least a sentence (20 characters) first.'}</WhyNot>
              <button
                type="button" className="btn btn-sm btn-primary" aria-describedby={(text.trim().length < 20) ? 'why-passguide-72' : undefined} disabled={text.trim().length < 20}
                onClick={async () => {
                  await draft.flush();
                  void r.core.updatePass3(id, { rebuild: text, rebuildFinished: true });
                  r.setHidePaper(false);
                }}
              >
                I have finished my rebuild
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void r.core.updatePass3(id, { rebuildFinished: false })}>Edit my rebuild</button>
          )}
        </div>
        <GenerateSaid g={g} of="rebuild-hint" />
        {hints.map((f) => <AiItem key={f.id} f={f} />)}
      </section>

      <section className="panel-section" aria-labelledby="p3-cmp">
        <SectionTitle id="p3-cmp" actions={r.canAsk({ kind: 'rebuild-compare' }) && p3.rebuildFinished && <GenerateButton label="Compare with the paper" busy={g.busy === 'rebuild-compare'} onClick={() => ask('rebuild-compare')} />}>2 · Compare</SectionTitle>
        {!p3.rebuildFinished ? (
          <p className="small muted">The comparison opens after you say your rebuild is finished, so it cannot shape what you write.</p>
        ) : (
          <>
            <GenerateSaid g={g} of="rebuild-compare" />
            {earlier && <p className="callout callout-warn small">A comparison below was made for an earlier version of your rebuild.</p>}
            {cut && <p className="callout callout-warn small">Your rebuild did not fit into one request: only its beginning was compared, so what is said to be left out may stand further down.</p>}
            {COMPARED.map(({ list, field, said: heading }) => (
              <div key={list}>
                <OwnPoints label={heading} field={field} />
                {compare.filter((f) => f.meta?.list === list).map((f) => (
                  <AiItem key={f.id} f={f}>{f.meta?.yours && <div className="small muted">In your rebuild: “{String(f.meta.yours)}”</div>}</AiItem>
                ))}
              </div>
            ))}
          </>
        )}
      </section>

      <Nuggets kept={kept} ask={r.canAsk({ kind: 'nuggets' }) && <GenerateButton label="Propose nuggets" busy={g.busy === 'nuggets'} onClick={() => ask('nuggets')} />} told={<GenerateSaid g={g} of="nuggets" />} />
      <Links kept={kept} ask={r.canAsk({ kind: 'links' }) && <GenerateButton label="Suggest links" busy={g.busy === 'links'} disabled={!kept.length} reason="Keep a nugget first" onClick={() => ask('links')} />} told={<GenerateSaid g={g} of="links" />} />
      <Problems kept={kept} ask={r.canAsk({ kind: 'open-problems' }) && <GenerateButton label="Find open problems" busy={g.busy === 'open-problems'} disabled={!kept.length} reason="Keep a nugget first" onClick={() => ask('open-problems')} />} told={<GenerateSaid g={g} of="open-problems" />} />
      <Handout kept={kept} ask={r.canAsk({ kind: 'handout' }) && <GenerateButton label="Help with the wording" busy={g.busy === 'handout'} onClick={() => ask('handout')} />} told={<GenerateSaid g={g} of="handout" />} />
    </div>
  );
}

interface Part { kept: Nugget[]; ask: ReactNode; told: ReactNode }

/** The reader's own comparison, a point on each line. */
function OwnPoints({ label, field }: { label: string; field: 'leftOut' | 'added' | 'notChallenged' }) {
  const r = useReader();
  return (
    <label className="field small">
      <span className="strong">{label}</span>
      <DraftArea rows={2} maxLength={20_000} placeholder="In your own words, one point on each line" saved={r.reader.pass3.own?.[field] ?? ''} save={(t) => r.core.updatePass3(r.wv.work.id, { own: { [field]: t } })} />
    </label>
  );
}

function Nuggets({ kept, ask, told }: Part) {
  const r = useReader();
  const change = useChange();
  const proposed = useVisibleFragments((f) => f.kind === 'nugget');
  const [kind, setKind] = useState<Nugget['kind']>('claim');
  const [text, setText] = useState('');
  return (
    <section className="panel-section" aria-labelledby="p3-nug">
      <SectionTitle id="p3-nug" actions={ask}>3 · Nuggets</SectionTitle>
      <p className="small muted">Single claims, methods and ideas you want to use again. Select a passage in the paper to keep one with its place, or write one here.</p>
      {told}
      {kept.map((n) => <NuggetRow key={n.id} n={n} />)}
      <form
        className="row-wrap" aria-label="New nugget"
        onSubmit={(e) => {
          e.preventDefault();
          void change.run(() => r.core.saveNugget({ workId: r.wv.work.id, kind, text, quote: '', pieceId: r.currentUnit ?? 'paper', checked: true })).then((ok) => { if (ok) setText(''); });
        }}
      >
        <input className="input input-sm" style={{ flexBasis: '100%' }} aria-label="New nugget" placeholder="What do you want to keep?" value={text} onChange={(e) => setText(e.target.value)} />
        <KindSelect value={kind} onChange={setKind} label="Kind of the new nugget" />
        <button type="submit" className="btn btn-sm" disabled={!text.trim()}>Add</button>
      </form>
      {change.problem}
      <Proposals all={proposed} what="nugget" take="Keep">{(f) => <span className="pill">{KIND[f.meta?.nuggetKind as Nugget['kind']] ?? 'Claim'}</span>}</Proposals>
    </section>
  );
}

const KindSelect = ({ value, onChange, label }: { value: Nugget['kind']; onChange: (k: Nugget['kind']) => void; label: string }) => (
  <select className="select select-sm" aria-label={label} value={value} onChange={(e) => onChange(e.target.value as Nugget['kind'])}>
    {KINDS.map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
  </select>
);

function NuggetRow({ n }: { n: Nugget }) {
  const r = useReader();
  const change = useChange();
  const [draft, setDraft] = useState<string | null>(null);
  const links = r.snap.nuggetLinks.filter((l) => l.nuggetId === n.id).length;
  return (
    <div className="own-block" data-nugget={n.id}>
      <div className="row-wrap">
        <KindSelect value={n.kind} label={`Kind of “${n.text.slice(0, 60)}”`} onChange={(kind) => void change.run(() => r.core.updateNugget(n.id, { kind }))} />
        <Worded by={n.model} />
        <span className="spacer" />
        {draft === null && <button type="button" className="link-btn small" onClick={() => setDraft(n.text)} aria-label={`Edit “${n.text.slice(0, 60)}”`}>Edit</button>}
        <button type="button" className="link-btn small" title={links ? `Its ${plural(links, 'link')} ${links === 1 ? 'goes' : 'go'} with it` : undefined} onClick={() => void change.run(() => r.core.removeNugget(n.id))} aria-label={`Remove “${n.text.slice(0, 60)}”`}>Remove{links ? ` with ${plural(links, 'link')}` : ''}</button>
      </div>
      {draft === null ? <div className="pre-wrap">{n.text}</div> : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void change.run(() => r.core.updateNugget(n.id, { text: draft })).then((ok) => { if (ok) setDraft(null); }); }}>
          <textarea className="textarea" rows={3} aria-label="Text of the nugget" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="row"><button type="submit" className="btn btn-sm" disabled={!draft.trim()}>Save</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setDraft(null)}>Cancel</button></div>
        </form>
      )}
      {n.quote && <QuoteButton pieceId={n.pieceId} text={n.quote} verified at={n.at ? (n.versionId && n.versionId !== r.versionId ? null : n.at) : undefined} />}
      {change.problem}
    </div>
  );
}

function Links({ kept, ask, told }: Part) {
  const r = useReader();
  const links = r.snap.nuggetLinks.filter((l) => l.workId === r.wv.work.id);
  const proposed = useVisibleFragments((f) => f.kind === 'link');
  return (
    <section className="panel-section" aria-labelledby="p3-links">
      <SectionTitle id="p3-links" actions={ask}>4 · Links</SectionTitle>
      <p className="small muted">What a nugget has to do with a project of yours, or with another paper you know.</p>
      {told}
      {links.map((l) => <KeptLink key={l.id} l={l} />)}
      {kept.length > 0 && <NewLinkForm kept={kept} />}
      <Proposals all={proposed} what="link" take="Accept link" why={(f) => (f.checked ? null : 'Read both passages, then mark it as checked above.')}>
        {(f) => <BothPassages f={f} />}
      </Proposals>
    </section>
  );
}

/** The most papers offered at once; a search narrows them. */
const OFFERED = 30;

function NewLinkForm({ kept }: { kept: Nugget[] }) {
  const r = useReader();
  const change = useChange();
  const [nuggetId, setNugget] = useState('');
  const [find, setFind] = useState('');
  const [to, setTo] = useState('');
  const [relation, setRelation] = useState<NuggetLink['relation'] | ''>('');
  const [there, setThere] = useState('');
  const q = find.trim().toLowerCase();
  const projects = r.snap.projects.filter((p) => p.name.toLowerCase().includes(q));
  const works = r.snap.works.filter((w) => !w.group && w.work.id !== r.wv.work.id && w.work.title.toLowerCase().includes(q));
  const [kind, id] = [to.slice(0, to.indexOf(':')) as NuggetLink['target']['kind'], to.slice(to.indexOf(':') + 1)];
  const may: readonly NuggetLink['relation'][] = to ? RELATIONS[kind] : [];
  const from = nuggetId || kept[0]!.id;
  return (
    <details>
      <summary className="small">Link a nugget yourself</summary>
      <form
        className="stack" aria-label="New link"
        onSubmit={(e) => {
          e.preventDefault();
          if (!to || !relation) return;
          void change.run(() => r.core.saveLink({ nuggetId: from, target: { kind, id }, relation, there, remark: '' })).then((ok) => { if (ok) { setTo(''); setRelation(''); setThere(''); } });
        }}
      >
        <select className="select select-sm" aria-label="Nugget" value={from} onChange={(e) => setNugget(e.target.value)}>{kept.map((n) => <option key={n.id} value={n.id}>{n.text.slice(0, 100)}</option>)}</select>
        <input className="input input-sm" aria-label="Find a project or paper" placeholder="Find a project or paper" value={find} onChange={(e) => { setFind(e.target.value); setTo(''); setRelation(''); }} />
        <select className="select select-sm" aria-label="Project or paper" value={to} onChange={(e) => { setTo(e.target.value); setRelation(''); }}>
          <option value="">Choose a project or paper</option>
          {projects.length > 0 && <optgroup label="Your projects">{projects.slice(0, OFFERED).map((p) => <option key={p.id} value={`project:${p.id}`}>{p.name}</option>)}</optgroup>}
          {works.length > 0 && <optgroup label={works.length > OFFERED ? `Papers (${OFFERED} of ${works.length}: search for others)` : 'Papers'}>{works.slice(0, OFFERED).map((w) => <option key={w.work.id} value={`work:${w.work.id}`}>{w.work.title || 'Untitled paper'}</option>)}</optgroup>}
        </select>
        <select className="select select-sm" aria-label="Relation" value={relation} disabled={!to} onChange={(e) => setRelation(e.target.value as NuggetLink['relation'])}>
          <option value="">How they are related</option>
          {may.map((x) => <option key={x} value={x}>{RELATION[x]}</option>)}
        </select>
        <input className="input input-sm" aria-label="Passage from the other side" placeholder="A passage from the other side (optional)" value={there} onChange={(e) => setThere(e.target.value)} />
        <button type="submit" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!to || !relation}>Add link</button>
        {change.problem}
      </form>
    </details>
  );
}

function Problems({ kept, ask, told }: Part) {
  const r = useReader();
  const nav = useNav();
  const change = useChange();
  const problems = r.snap.problems.filter((p) => p.workId === r.wv.work.id);
  const proposed = useVisibleFragments((f) => f.kind === 'open-problem');
  const [title, setTitle] = useState('');
  const [why, setWhy] = useState('');
  const [nuggetId, setNugget] = useState('');
  const text = (id: Id | null) => r.snap.nuggets.find((n) => n.id === id)?.text;
  return (
    <section className="panel-section" aria-labelledby="p3-op">
      <SectionTitle id="p3-op" actions={ask}>5 · Open problems</SectionTitle>
      <p className="small muted">What you left out, nobody challenged, or contradicts another work can be a problem worth solving.</p>
      {told}
      {problems.map((p) => (
        <div key={p.id} className="own-block">
          <strong>{p.title}</strong>
          <div className="row-wrap">
            <Worded by={p.model} />
            <span className="spacer" />
            {p.status === 'promoted' ? <span className="pill pill-ok">Research idea</span> : <button type="button" className="link-btn small" onClick={() => void change.run(() => r.core.removeProblem(p.id))} aria-label={`Remove “${p.title}”`}>Remove</button>}
          </div>
          {p.whyItMatters && <div className="small">Why it matters: {p.whyItMatters}</div>}
          {text(p.nuggetId) && <div className="small muted">Comes from: {text(p.nuggetId)}</div>}
        </div>
      ))}
      {problems.length > 0 && <button type="button" className="btn btn-sm" onClick={() => nav.goArea('ideas', { view: 'problems' })}><Sparkles size={13} aria-hidden /> Open in Research Ideas</button>}
      {change.problem}
      <details>
        <summary className="small">Write one yourself</summary>
        <form
          className="stack" aria-label="New open problem"
          onSubmit={(e) => {
            e.preventDefault();
            void change.run(() => r.core.saveProblem({ title, whyItMatters: why, workId: r.wv.work.id, nuggetId: nuggetId || null })).then((ok) => { if (ok) { setTitle(''); setWhy(''); } });
          }}
        >
          <input className="input input-sm" aria-label="Open problem" placeholder="What is not solved?" value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea className="textarea" rows={2} aria-label="Why it matters" placeholder="Why does it matter?" value={why} onChange={(e) => setWhy(e.target.value)} />
          <select className="select select-sm" aria-label="Nugget it comes from" value={nuggetId} onChange={(e) => setNugget(e.target.value)}>
            <option value="">From no nugget</option>
            {kept.map((n) => <option key={n.id} value={n.id}>{n.text.slice(0, 100)}</option>)}
          </select>
          <button type="submit" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!title.trim() || !why.trim()}>Save</button>
        </form>
      </details>
      <Proposals all={proposed} what="problem" take="Save as open problem">
        {(f) => (
          <div className="stack small">
            <div>Why it matters: {String(f.meta?.why ?? '')}</div>
            {text(String(f.meta?.nuggetId)) && <div className="muted">Comes from: {text(String(f.meta?.nuggetId))}</div>}
          </div>
        )}
      </Proposals>
    </section>
  );
}

function Handout({ kept, ask, told }: Part) {
  const r = useReader();
  const [open, setOpen] = useState(false);
  const problems = r.snap.problems.filter((p) => p.workId === r.wv.work.id && p.status !== 'dropped');
  const wording = useVisibleFragments((f) => f.kind === 'handout' && f.meta?.forId !== undefined);
  const something = kept.length + problems.length > 0;
  const change = useChange();
  const about = (f: AiFragment) => kept.find((n) => n.id === f.meta?.forId)?.text ?? problems.find((p) => p.id === f.meta?.forId)?.title;
  /** Why a wording is not used, whatever was decided about it. */
  const not = (f: AiFragment) => {
    const now = about(f);
    return now === undefined ? 'What it was for is no longer here.' : fitsWording(f, now) ? null : 'You changed what it was for since, so it is not used.';
  };
  const isFor = (f: AiFragment) => <div className="small muted">{f.meta?.part === 'question' ? 'A question for' : 'For'}: {about(f) ?? 'something no longer here'}</div>;
  const taken = wording.filter((f) => f.decision === 'accepted' || f.decision === 'edited');
  return (
    <section className="panel-section" aria-labelledby="p3-hand">
      <SectionTitle id="p3-hand" actions={something && ask}>6 · Handout</SectionTitle>
      <p className="small muted">{something ? `One page for others: ${plural(kept.length, 'nugget')} with ${kept.length === 1 ? 'its place' : 'their places'} in the paper, and ${plural(problems.length, 'open problem')} with a question each.` : 'One page for others, made of your nuggets and open problems.'}</p>
      {told}
      <button type="button" className="btn btn-sm" disabled={!something} onClick={() => setOpen(true)}>Put the handout together…</button>
      {change.problem}
      {taken.length > 0 && (
        <details>
          <summary className="small">{plural(taken.filter((f) => not(f) === null).length, 'proposed wording')} will be used</summary>
          {taken.map((f) => (
            <AiItem key={f.id} f={f}>
              {isFor(f)}
              <div className="row-wrap">
                {not(f) && <span className="small muted">{not(f)}</span>}
                <span className="spacer" />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void change.run(() => r.core.decideFragment(f.id, 'rejected'))}>Do not use it</button>
              </div>
            </AiItem>
          ))}
        </details>
      )}
      <Proposals all={wording} what="wording" take="Use it" why={not}>{isFor}</Proposals>
      {open && <HandoutDialog nuggets={kept} problems={problems} wording={wording} onClose={() => setOpen(false)} />}
    </section>
  );
}
