import { useState, type ReactNode } from 'react';
import { Compass } from 'lucide-react';
import { asWords } from '@researchbase/domain/ai/answer';
import type { Pass1Patch } from '@researchbase/domain/client';
import type { HighlightCategory, Pass1Record } from '@researchbase/domain/types';
import { CategoryMark, SectionTitle } from '../../components/bits';
import { CATEGORY_LABEL, shortDate, yearLabel } from '../../format';
import { markOfProposal } from '../marking';
import { useNav } from '../../nav';
import { LinksState } from '../../graph/LinksState';
import { usePaperLinksOf } from '../../graph/usePaperLinks';
import { neighboursWith, useReader, useVisibleFragments } from '../context';
import { DraftArea, DraftLine } from '../useDraft';
import { useGenerate } from '../useGenerate';
import { AiItem, GenerateButton, GenerateSaid, LabelsMean } from './AiItem';
import { anchorFromRange } from '@researchbase/domain/pdftext';
import { getDraft, setDraft } from './drafts';
import { isRemote } from '../../../remote/remoteCore';
import { NextInTriage } from '../../discover/Triage';
import { FieldRing } from './FieldRing';
import { KnownBefore, RelatedInLibrary, useReaderContext } from './RelatedInLibrary';

type C = keyof Pass1Record['fiveCs'];
const FIVE_CS: { c: C; label: string; hint: string }[] = [
  { c: 'category', label: 'Category', hint: 'What type of paper is this?' },
  { c: 'context', label: 'Context', hint: 'Which papers is it related to?' },
  { c: 'correctness', label: 'Correctness', hint: 'Do the assumptions appear valid?' },
  { c: 'contributions', label: 'Contributions', hint: 'What are the main contributions?' },
  { c: 'clarity', label: 'Clarity', hint: 'Is it well written?' },
];
const CONSIDER: { k: keyof Pass1Record['considered']; label: string }[] = [
  { k: 'credentials', label: 'Authors’ credentials' },
  { k: 'audience', label: 'Implicit audience' },
  { k: 'overt', label: 'Overt message' },
  { k: 'covert', label: 'Covert message' },
];
const DECISIONS: { d: Pass1Record['decision']; label: string }[] = [
  { d: 'continue', label: 'Continue to Pass 2' },
  { d: 'stop', label: 'Stop here' },
  { d: 'skip', label: 'Skip' },
  { d: 'reference', label: 'Save for reference' },
  { d: 'later', label: 'Read later' },
  { d: 'assign', label: 'Assign to reading group' },
];
const CATS: HighlightCategory[] = ['question', 'claim', 'evidence', 'assumption'];

export function Pass1Guide() {
  const r = useReader();
  const g = useGenerate();
  const p1 = r.reader.pass1;
  const id = r.wv.work.id;
  const bg = useVisibleFragments((f) => f.kind === 'background');
  const hl = useVisibleFragments((f) => f.kind === 'highlight');
  const cs = useVisibleFragments((f) => f.kind === 'five-c');
  const plan = useVisibleFragments((f) => f.kind === 'plan');
  const save = (patch: Pass1Patch) => void r.core.updatePass1(id, patch);
  const context = useReaderContext();
  // A model reads the text; without one every step is still there by hand, on the title and the abstract.
  const ai = r.aiOn && !!r.doc;
  const noFile = !r.doc && !r.wv.versions?.some((v) => v.version.kind === 'pdf');

  return (
    <div className="guide">
      {noFile && (
        <section className="panel-section" aria-label="Title and abstract">
          <p className="small">There is no PDF of this paper here, so this first pass rests on its title and abstract.{r.aiOn && ' A model is not offered: there is no text for it to read.'}</p>
          {r.wv.work.abstract ? <p>{r.wv.work.abstract}</p> : <p className="muted small">No abstract is known. “Its page” in Discover or a PDF would show more.</p>}
        </section>
      )}
      <section className="panel-section" aria-labelledby="p1-bg">
        <SectionTitle id="p1-bg" actions={ai && <GenerateButton label={bg.length ? 'Refresh' : 'List background'} busy={g.busy === 'pass1-background'} onClick={() => void g.run({ kind: 'pass1-background' })} />}>
          1 · Background
        </SectionTitle>
        <GenerateSaid g={g} of="pass1-background" />
        <p className="muted small">What the paper assumes you know. Mark each item.</p>
        {r.aiOn && !noFile && <LabelsMean />}
        {bg.length === 0 && <p className="muted small">{r.aiOn && !noFile ? 'Not listed yet.' : 'Write down the concepts you need to look up in your notes.'}</p>}
        {bg.map((f) => {
          const key = String(f.meta?.bgId ?? f.id);
          const state = p1.background[key] ?? 'undecided';
          return (
            <AiItem key={f.id} f={f} hideText>
              <div className="bg-term">
                <strong>{String(f.meta?.term)}</strong>
                {f.meta?.needed ? <span className="pill pill-warn">needed before Pass 2</span> : null}
              </div>
              <div className="small">{f.text}</div>
              <div className="small muted">
                {String(f.meta?.pointerKind)}: <span className="mono">{String(f.meta?.pointer)}</span>
              </div>
              {state === 'undecided' && <KnownBefore context={context} bgId={key} />}
              <div className="segmented" role="radiogroup" aria-label={`${String(f.meta?.term)}: what to do`} style={{ marginTop: 6 }}>
                {(
                  [
                    ['known', 'Known'],
                    ['lookup', 'Look up before Pass 2'],
                    ['skip', 'Skip'],
                  ] as const
                ).map(([v, l]) => (
                  <button key={v} type="button" role="radio" aria-checked={state === v} className={state === v ? 'is-on' : ''} onClick={() => save({ background: { ...p1.background, [key]: v } })}>
                    {l}
                  </button>
                ))}
              </div>
            </AiItem>
          );
        })}
      </section>

      <ContextRings related={context && <RelatedInLibrary context={context} />} />

      <section className="panel-section" aria-labelledby="p1-hl">
        <SectionTitle id="p1-hl" actions={ai && <GenerateButton label={hl.length ? 'Propose more' : 'Propose highlights'} busy={g.busy === 'pass1-highlights'} onClick={() => void g.run({ kind: 'pass1-highlights' })} />}>
          3 · Highlights
        </SectionTitle>
        <GenerateSaid g={g} of="pass1-highlights" />
        <div className="row-wrap small" aria-label="Highlight legend">
          {CATS.map((c) => (
            <CategoryMark key={c} category={c} />
          ))}
        </div>
        <p className="muted small">{noFile ? 'Highlights are made in the text of a PDF. Without one, write what the title and the abstract claim under the five Cs.' : `Skim title, abstract, headings and conclusions, guided by the colours.${r.aiOn ? ' Each proposal quotes the paper verbatim; correct or reject it.' : ''}`}</p>
        {hl.map((f) => (
          <AiItem key={f.id} f={f} hideText>
            <div className="row-wrap">
              {f.category && <CategoryMark category={f.category} />}
              <span className="pill pill-muted">{f.decision === 'rejected' ? 'Rejected' : f.decision === 'accepted' ? 'Kept' : f.decision === 'edited' ? 'Corrected' : 'Proposed'}</span>
              <span className="spacer" />
              <button type="button" className="btn btn-sm" title="It becomes your own mark, which says where it came from" onClick={() => { const mark = markOfProposal(r, f); void (mark ? r.addMark(mark) : r.core.decideFragment(f.id, 'accepted')); }} disabled={f.decision === 'accepted' && (!f.quote?.verified || r.snap.annotations.some((a) => a.fromAi?.id === f.id))}>
                Keep
              </button>
              <CorrectMenu fragmentId={f.id} />
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void r.core.decideFragment(f.id, 'rejected')} disabled={f.decision === 'rejected'}>
                Reject
              </button>
            </div>
          </AiItem>
        ))}
      </section>

      <section className="panel-section" aria-labelledby="p1-cs">
        <SectionTitle id="p1-cs" actions={ai && <GenerateButton label={cs.length ? 'Redraft' : 'Draft the five Cs'} busy={g.busy === 'pass1-fivecs'} onClick={() => void g.run({ kind: 'pass1-fivecs' })} />}>
          4 · Five Cs and decision
        </SectionTitle>
        <GenerateSaid g={g} of="pass1-fivecs" />
        {FIVE_CS.map(({ c, label, hint }) => {
          const draft = cs.filter((f) => f.meta?.c === c).at(-1);
          return (
            <div key={c} className="field">
              <label htmlFor={`fc-${c}`}>
                {label} <span className="muted">· {hint}</span>
              </label>
              {draft && asWords(draft.text) !== p1.fiveCs[c].text && (
                <AiItem f={draft}>
                  <button type="button" className="btn btn-sm" onClick={() => save({ fiveCs: { [c]: { text: asWords(draft.text), checked: false } } })}>
                    Use this draft
                  </button>
                </AiItem>
              )}
              <DraftArea id={`fc-${c}`} key={id} rows={2} saved={p1.fiveCs[c].text} save={(text) => r.core.updatePass1(id, { fiveCs: { [c]: { text, checked: p1.fiveCs[c].checked } } })} />
              <label className="check small">
                <input type="checkbox" checked={p1.fiveCs[c].checked} onChange={(e) => save({ fiveCs: { [c]: { ...p1.fiveCs[c], checked: e.target.checked } } })} />I checked this myself
              </label>
            </div>
          );
        })}
        <p className="small muted">Also consider:</p>
        {CONSIDER.map(({ k, label }) => (
          <div key={k} className="field">
            <label htmlFor={`cons-${k}`}>{label}</label>
            <DraftLine id={`cons-${k}`} key={id} saved={p1.considered[k]} save={(t) => r.core.updatePass1(id, { considered: { [k]: t } })} />
          </div>
        ))}
        <div className="field">
          <label id="dec-label">Your decision</label>
          <div className="row-wrap" role="radiogroup" aria-labelledby="dec-label">
            {DECISIONS.map(({ d, label }) => (
              <button key={d} type="button" role="radio" aria-checked={p1.decision === d} className={`btn btn-sm ${p1.decision === d ? 'btn-primary' : ''}`} onClick={() => save({ decision: d })}>
                {label}
              </button>
            ))}
          </div>
          {p1.decision === 'continue' && noFile && <p className="muted small">Pass 2 reads the text: import the PDF of this paper first.</p>}
          {p1.decision === 'continue' && !noFile && (
            <button type="button" className="btn btn-sm" style={{ marginTop: 6, alignSelf: 'flex-start' }} onClick={() => void r.core.setMode(id, 'pass2')}>
              Start Pass 2 now
            </button>
          )}
        </div>
        <NextInTriage core={r.core} snap={r.snap} workId={id} />
        <ReadingPlan planFragments={plan} />
      </section>

      <Pass1Note />
    </div>
  );
}

function CorrectMenu({ fragmentId }: { fragmentId: string }) {
  const r = useReader();
  const [open, setOpen] = useState(false);
  const f = r.snap.aiFragments.find((x) => x.id === fragmentId);
  if (!f?.quote) return null;
  const correct = async (category: HighlightCategory) => {
    setOpen(false);
    // The reader's correction becomes their own highlight; the proposal is set aside.
    const piece = r.doc?.pieces.find((p) => p.id === f.quote!.pieceId);
    await r.addMark({
      workId: r.wv.work.id,
      anchor: f.quote!.at && r.pdf && f.versionId === r.versionId ? anchorFromRange(r.pdf.map, r.versionId!, f.quote!.at.page, f.quote!.at.start, f.quote!.at.end) : { versionId: r.versionId ?? '', pieceId: f.quote!.pieceId, quote: f.quote!.text, prefix: '', suffix: '', start: 0, end: f.quote!.text.length, page: piece?.page ?? 1 },
      category,
      body: `Corrected from AI proposal (${CATEGORY_LABEL[f.category ?? 'note']}).`,
      audience: { kind: 'private' },
    });
    await r.core.decideFragment(f.id, 'rejected');
  };
  return (
    <span style={{ position: 'relative' }}>
      <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        Correct…
      </button>
      {open && (
        <div className="popup-menu" role="menu" style={{ position: 'absolute', right: 0, top: 26 }}>
          {CATS.filter((c) => c !== f.category).map((c) => (
            <button key={c} type="button" role="menuitem" className="menu-item" onClick={() => void correct(c)}>
              <CategoryMark category={c} />
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

function ContextRings({ related }: { related: ReactNode }) {
  const r = useReader();
  const nav = useNav();
  const id = r.wv.work.id;
  const p1 = r.reader.pass1;
  const [known, setKnown] = useState(() => getDraft(`rb.neigh.${id}`));
  const title = (wid: string) => r.snap.works.find((w) => w.work.id === wid)?.work.title ?? 'Unavailable';
  const links = usePaperLinksOf(r.core, r.snap, [id], 'around');
  const inner = links.edges
    .filter((e) => (e.from === id || e.to === id) && (e.kind !== 'ai-suggested' || r.aiOn))
    .map((e) => {
      const other = e.from === id ? e.to : e.from;
      const rel =
        e.kind === 'cites'
          ? e.from === id
            ? 'cites'
            : 'cited by'
          : e.kind === 'similar'
            ? e.label ?? `similar (${Math.round((e.score ?? 0) * 100)}%)`
            : e.kind === 'researcher'
              ? `${e.label ?? 'linked'} (researcher)`
              : 'AI suggestion, pending';
      return { other, rel, edge: e };
    });
  const innerIds = new Set(inner.map((x) => x.other));
  const outer = r.snap.works
    .filter((w) => w.work.id !== id && !innerIds.has(w.work.id) && w.projectIds.some((p) => r.wv.projectIds.includes(p)))
    .sort((a, b) => (b.work.citationCount ?? -1) - (a.work.citationCount ?? -1))
    .slice(0, 4);
  const gone = p1.neighbours.filter((n) => !r.snap.works.some((w) => w.work.id === n));
  const keep = (change: Parameters<typeof neighboursWith>[2]) => void r.core.updatePass1(id, { neighbours: neighboursWith(r.wv.reader?.pass1.neighbours ?? [], r.snap.mergedPapers, change) });
  const toggleKeep = (wid: string) => keep(p1.neighbours.includes(wid) ? { drop: [wid] } : { add: wid });
  return (
    <section className="panel-section" aria-labelledby="p1-ctx">
      <SectionTitle id="p1-ctx">2 · Context in two rings</SectionTitle>
      <div className="small muted">Inner ring: your library</div>
      <LinksState links={links} />
      <ul className="ring-list">
        {inner.length === 0 && !related && links.state === 'answered' && (
          <li className="muted small">
            No links to papers in your library are known.{!links.listed.includes(id) && ' What this paper cites is not known: its reference list is not on this computer or could not be read.'}
          </li>
        )}
        {inner.map(({ other, rel, edge }) => (
          <li key={edge.id} className={edge.kind === 'ai-suggested' ? 'is-ai' : ''}>
            <label className="check small">
              <input type="checkbox" checked={p1.neighbours.includes(other)} onChange={() => toggleKeep(other)} aria-label={`Keep ${title(other)} as a neighbour`} />
            </label>
            <span className={`pill ${edge.kind === 'cites' ? 'pill-accent' : edge.kind === 'ai-suggested' ? 'pill-ai' : ''}`}>{rel}</span>
            <button type="button" className="link-btn truncate" onClick={() => nav.openPaper(other)} title={title(other)}>
              {title(other)}
            </button>
          </li>
        ))}
      </ul>
      {related}
      <div className="small muted">Outer ring: the field around it</div>
      {isRemote(r.core) ? <FieldRing key={id} core={r.core} /> : <ul className="ring-list">
        {outer.map((w) => (
          <li key={w.work.id}>
            <label className="check small">
              <input type="checkbox" checked={p1.neighbours.includes(w.work.id)} onChange={() => toggleKeep(w.work.id)} aria-label={`Keep ${w.work.title} as a neighbour`} />
            </label>
            {w.work.citationCount != null && <span className="pill">cited {w.work.citationCount}</span>}
            <button type="button" className="link-btn truncate" onClick={() => nav.openPaper(w.work.id)} title={w.work.title}>
              {w.work.title}
            </button>
          </li>
        ))}
      </ul>}
      <button type="button" className="btn btn-sm" onClick={() => nav.goArea('discover', { seed: id })}>
        <Compass size={13} aria-hidden /> Discover more around this paper
      </button>
      <div className="field" style={{ marginTop: 8 }}>
        <label id="neigh-q">Do I know this neighbourhood?</label>
        <div className="segmented" role="radiogroup" aria-labelledby="neigh-q">
          {['yes', 'partly', 'no'].map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={known === v}
              className={known === v ? 'is-on' : ''}
              onClick={() => {
                setKnown(v);
                setDraft(`rb.neigh.${id}`, v);
              }}
            >
              {v === 'yes' ? 'Yes' : v === 'partly' ? 'Partly' : 'No'}
            </button>
          ))}
        </div>
        <span className="field-hint">Keep only a few neighbours: {p1.neighbours.length} kept.</span>
        {gone.length > 0 && (
          <div className="small">
            {gone.length === 1 ? 'One of them is' : `${gone.length} of them are`} no longer in your library. In Trash, a paper can be restored.{' '}
            <button type="button" className="link-btn" onClick={() => keep({ drop: gone })}>Keep {gone.length === 1 ? 'it' : 'them'} no longer</button>
          </div>
        )}
      </div>
    </section>
  );
}

function ReadingPlan({ planFragments }: { planFragments: ReturnType<typeof useVisibleFragments> }) {
  const r = useReader();
  const g = useGenerate();
  const plan = r.reader.pass1.plan;
  const [item, setItem] = useState('');
  const save = (p: string[]) => void r.core.updatePass1(r.wv.work.id, { plan: p });
  const drafts = planFragments.filter((f) => !plan.includes(asWords(f.text)));
  return (
    <div className="field">
      <div className="row">
        <label htmlFor="plan-add" className="grow">
          Reading plan for Pass 2
        </label>
        {r.aiOn && r.doc && r.reader.pass1.decision === 'continue' && <GenerateButton label="Draft plan" busy={g.busy === 'pass1-plan'} onClick={() => void g.run({ kind: 'pass1-plan' })} />}
      </div>
      <GenerateSaid g={g} />
      <ol className="plan-list">
        {plan.map((p, i) => (
          <li key={`${p}-${i}`}>
            <span className="grow">{p}</span>
            <button type="button" className="icon-btn" aria-label={`Remove plan item ${i + 1}`} onClick={() => save(plan.filter((_, k) => k !== i))}>
              ×
            </button>
          </li>
        ))}
      </ol>
      {drafts.length > 0 && (
        <div className="ai-block">
          <div className="small">{drafts.length} drafted item(s) not in your plan.</div>
          <button type="button" className="btn btn-sm" onClick={() => save([...plan, ...drafts.map((d) => asWords(d.text))])}>
            Add drafted items
          </button>
        </div>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (item.trim()) save([...plan, item.trim()]);
          setItem('');
        }}
      >
        <input id="plan-add" className="input grow" placeholder="Add an open question or something to look up" value={item} onChange={(e) => setItem(e.target.value)} />
        <button type="submit" className="btn btn-sm">
          Add
        </button>
      </form>
    </div>
  );
}

function Pass1Note() {
  const r = useReader();
  const p1 = r.reader.pass1;
  const w = r.wv.work;
  const lookups = Object.values(p1.background).filter((x) => x === 'lookup').length;
  const kept = r.snap.aiFragments.filter((f) => f.workId === w.id && f.kind === 'highlight' && f.decision === 'accepted').length;
  const own = r.snap.annotations.filter((a) => a.workId === w.id && a.authorId === r.snap.me.id).length;
  return (
    <section className="panel-section" aria-labelledby="p1-note">
      <SectionTitle id="p1-note">Pass 1 note</SectionTitle>
      <div className="note-card">
        <dl className="dl">
          <dt>Source</dt>
          <dd>
            {w.title} ({yearLabel(w.year)}){w.doi ? ` · doi:${w.doi}` : ''}
          </dd>
          <dt>Date</dt>
          <dd>{shortDate(r.reader.updatedAt === new Date(0).toISOString() ? new Date().toISOString() : r.reader.updatedAt)}</dd>
          <dt>Decision</dt>
          <dd>{DECISIONS.find((d) => d.d === p1.decision)?.label ?? 'Not decided yet'}</dd>
          {FIVE_CS.map(({ c, label }) => (
            <div key={c} style={{ display: 'contents' }}>
              <dt>{label}</dt>
              <dd>
                {p1.fiveCs[c].text || <span className="muted">empty</span>} {p1.fiveCs[c].text && !p1.fiveCs[c].checked && <span className="pill pill-warn">unchecked</span>}
              </dd>
            </div>
          ))}
          <dt>Neighbours</dt>
          <dd>{p1.neighbours.length ? p1.neighbours.map((n) => { const w = r.snap.works.find((x) => x.work.id === n)?.work; return w ? w.citationKey || w.title || 'Untitled paper' : 'a paper no longer in your library'; }).join(', ') : <span className="muted">none kept</span>}</dd>
          <dt>Plan</dt>
          <dd>{p1.plan.length ? `${p1.plan.length} item(s)` : <span className="muted">none</span>}</dd>
          <dt>Highlights</dt>
          <dd>
            {kept} AI kept · {own} your own · {lookups} to look up
          </dd>
        </dl>
        <p className="small muted" style={{ marginTop: 6 }}>
          Saved automatically on this computer, linked to the paper. Unchecked items stay marked as unchecked.
        </p>
      </div>
    </section>
  );
}
