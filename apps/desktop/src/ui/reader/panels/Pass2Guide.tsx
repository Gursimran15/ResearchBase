import { useEffect, useState } from 'react';
import { CheckCircle2, Eye, RotateCcw } from 'lucide-react';
import { isMarkedRead, PIECE_ORDER } from '@researchbase/domain/policy/aiVisibility';
import type { PieceState } from '@researchbase/domain/types';
import { SectionTitle } from '../../components/bits';
import { PIECE_LABEL } from '../../format';
import { pieceName, useReader, useVisibleFragments } from '../context';
import { useGenerate } from '../useGenerate';
import { AiItem, GenerateButton, GenerateSaid, LabelsMean, Locked } from './AiItem';
import { saveQa } from '../saveNote';
import { SaveNote } from './AiItem';
import { clearDraft, getDraft, setDraft } from './drafts';
import { Neighbours } from './Neighbours';

const RUNG_LABEL: Record<string, string> = {
  problem: 'What is the problem?',
  'why-hard': 'Why is it hard?',
  'key-idea': 'What is the key idea?',
  evidence: 'What is the evidence?',
  assumptions: 'What is assumed?',
  generic: 'From the ladder',
};

function draftKey(workId: string, pieceId: string, qid: string) {
  return `researchbase.draft.${workId}.${pieceId}.${qid}`;
}

/** Pass 2: one piece at a time, reader first (READ-MODE-03, READ-PTWO-01..05). */
export function Pass2Guide() {
  const r = useReader();
  const pieces = r.units;
  const pieceId = r.currentUnit ?? pieces[0]?.id ?? null;
  const piece = pieces.find((p) => p.id === pieceId);
  const state: PieceState = (pieceId && r.reader.pieces[pieceId]) || 'unread';
  const clear = pieces.filter((p) => r.reader.pieces[p.id] === 'clear').length;
  const read = pieces.filter((p) => isMarkedRead(r.reader.pieces[p.id])).length;
  const set = (s: PieceState) => pieceId && void r.core.setPieceState(r.wv.work.id, pieceId, s);
  if (!piece || !pieceId) return <p className="panel-section muted">This paper has no sections to work through.</p>;

  return (
    <div className="guide">
      <section className="panel-section">
        <div className="row small">
          <span className="grow">
            {clear} of {pieces.length} pieces clear · {read} read
          </span>
        </div>
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={pieces.length} aria-valuenow={clear} aria-label={`${clear} of ${pieces.length} pieces clear`}>
          <span style={{ width: `${(clear / Math.max(1, pieces.length)) * 100}%` }} />
        </div>
        {r.aiOn && <LabelsMean />}
      </section>
      <section className="panel-section" aria-labelledby="p2-piece">
        <SectionTitle id="p2-piece">Current piece</SectionTitle>
        <div className="row" style={{ marginBottom: 6 }}>
          <strong className="grow">{pieceName(piece)}</strong>
          <span className="small muted">p. {piece.page}</span>
        </div>
        <ol className="ladder" aria-label="Piece state">
          {PIECE_ORDER.map((s) => (
            <li key={s} className={`${s === state ? 'is-now' : ''} ${PIECE_ORDER.indexOf(s) < PIECE_ORDER.indexOf(state) ? 'is-done' : ''}`} aria-current={s === state ? 'step' : undefined}>
              {PIECE_LABEL[s]}
              {(s === 'read' || s === 'clear') && <span className="sr-only"> (set by you)</span>}
            </li>
          ))}
        </ol>
        <div className="row-wrap" style={{ marginTop: 8 }}>
          {state === 'unread' ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => set('read')} title="Shortcut: M">
              <Eye size={13} aria-hidden /> Mark {pieceName(piece)} as read <kbd>M</kbd>
            </button>
          ) : (
            <>
              {state !== 'clear' && (
                <button type="button" className="btn btn-sm" onClick={() => set('clear')} title="Only you decide when a piece is clear">
                  <CheckCircle2 size={13} aria-hidden /> This piece is clear
                </button>
              )}
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => set('unread')} title="Hides AI content for this piece again; nothing is deleted">
                <RotateCcw size={13} aria-hidden /> Set back to unread
              </button>
            </>
          )}
          <span className="spacer" />
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => nextPiece(r, 1)}>
            Next piece <kbd>J</kbd>
          </button>
        </div>
      </section>

      {state === 'unread' ? (
        <section className="panel-section">
          <Locked>
            <strong>Mark this section as read first.</strong> Read {pieceName(piece)} yourself. Until you mark it as read, no AI summary, explanation, question, highlight or comparison about it is shown — including highlights from Pass 1. Your own notes stay visible.
          </Locked>
        </section>
      ) : r.aiOn ? (
        <QuestionLoop pieceId={pieceId} state={state} />
      ) : null}
      {state !== 'unread' && <ManualQA pieceId={pieceId} />}
      <SummaryCheck />
      <Neighbours />
    </div>
  );
}

function nextPiece(r: ReturnType<typeof useReader>, dir: 1 | -1) {
  const pieces = r.units;
  const i = pieces.findIndex((p) => p.id === r.currentUnit);
  const n = pieces[Math.max(0, Math.min(pieces.length - 1, i + dir))];
  if (n) r.goToUnit(n.id);
}

function QuestionLoop({ pieceId, state }: { pieceId: string; state: PieceState }) {
  const r = useReader();
  const g = useGenerate();
  const questions = useVisibleFragments((f) => f.kind === 'question' && f.pieceIds[0] === pieceId);
  const feedback = useVisibleFragments((f) => f.kind === 'feedback' && f.pieceIds[0] === pieceId);
  const q = questions.at(-1);
  const fb = q ? feedback.filter((f) => f.meta?.questionId === q.id) : [];
  const key = q ? draftKey(r.wv.work.id, pieceId, q.id) : '';
  const [answer, setAnswer] = useState('');
  useEffect(() => setAnswer(key ? getDraft(key) : ''), [key]);
  const advance = (to: PieceState) => {
    if (PIECE_ORDER.indexOf(to) > PIECE_ORDER.indexOf(state) && state !== 'clear') void r.core.setPieceState(r.wv.work.id, pieceId, to);
  };
  const ask = async () => {
    const res = await g.run({ kind: 'pass2-question', pieceId });
    if (res.ok) advance('questioned');
  };
  const check = async () => {
    if (!q) return;
    advance('answered');
    const res = await g.run({ kind: 'pass2-feedback', pieceId, questionId: q.id, answer });
    if (res.ok) {
      advance('checked');
      clearDraft(key);
    }
  };
  return (
    <section className="panel-section" aria-labelledby="p2-q">
      <SectionTitle id="p2-q" actions={<GenerateButton label={q ? 'Next question' : 'Ask me a question'} busy={g.busy === 'pass2-question'} onClick={() => void ask()} />}>
        Question ladder
      </SectionTitle>
      <GenerateSaid g={g} kept />
      {!q && <p className="small muted">One question at a time, getting harder: problem, why it is hard, key idea, evidence, assumptions.</p>}
      {questions.slice(0, -1).map((old) => (
        <details key={old.id} className="small">
          <summary>{old.text}</summary>
          {feedback
            .filter((f) => f.meta?.questionId === old.id)
            .map((f) => (
              <AiItem key={f.id} f={f} />
            ))}
        </details>
      ))}
      {q && (
        <>
          <AiItem f={q}>
            <span className="pill pill-ai">{RUNG_LABEL[String(q.meta?.rung)] ?? 'Question'}</span>
          </AiItem>
          {fb.length === 0 ? (
            <div className="field" style={{ marginTop: 8 }}>
              <label htmlFor={`ans-${q.id}`}>Your answer</label>
              <textarea
                id={`ans-${q.id}`}
                className="textarea"
                rows={4}
                value={answer}
                onChange={(e) => {
                  setAnswer(e.target.value);
                  setDraft(key, e.target.value);
                }}
                placeholder="Answer in your own words. The draft is kept while ResearchBase is open; save it as a note to keep it."
              />
              <button type="button" className="btn btn-sm btn-ai" style={{ alignSelf: 'flex-start' }} disabled={!answer.trim() || !!g.busy} onClick={() => void check()}>
                {g.busy === 'pass2-feedback' ? 'Checking…' : 'Check my answer against the text'}
              </button>
            </div>
          ) : (
            <>
              {typeof fb[0]!.meta?.answer === 'string' && <p className="small"><strong>Your answer:</strong> {fb[0]!.meta.answer}</p>}
              {fb.map((f) => <AiItem key={f.id} f={f} />)}
              <SaveNote save={() => saveQa(r, pieceId, { question: q.text, askedByModel: true, own: String(fb[0]!.meta?.answer ?? ''), passages: fb })} />
            </>
          )}
        </>
      )}
      <p className="small muted" style={{ marginTop: 6 }}>
        A good or poor answer never changes whether the piece is clear. You decide that.
      </p>
    </section>
  );
}

/** The same piece worked through by hand, with AI off, offline or failing. */
function ManualQA({ pieceId }: { pieceId: string }) {
  const r = useReader();
  const [q, setQ] = useState('');
  const [a, setA] = useState('');
  const [open, setOpen] = useState(!r.aiOn);
  const save = async () => {
    await saveQa(r, pieceId, { question: q, own: a, remark: '(Not checked by AI)' });
    setQ('');
    setA('');
  };
  return (
    <section className="panel-section">
      <button type="button" className="btn btn-sm btn-ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} Write your own question and answer
      </button>
      {open && (
        <div className="stack" style={{ marginTop: 6 }}>
          <input className="input" aria-label="Your question" placeholder="Your question" value={q} onChange={(e) => setQ(e.target.value)} />
          <textarea className="textarea" aria-label="Your answer" rows={3} placeholder="Your answer" value={a} onChange={(e) => setA(e.target.value)} />
          <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!q.trim()} onClick={() => void save()}>
            Save as note (not checked by AI)
          </button>
        </div>
      )}
    </section>
  );
}

function SummaryCheck() {
  const r = useReader();
  const g = useGenerate();
  const key = `researchbase.summary.${r.wv.work.id}`;
  const [text, setText] = useState(() => getDraft(key));
  const checks = useVisibleFragments((f) => f.kind === 'summary-check');
  const lastAt = checks.at(-1)?.createdAt;
  const latest = checks.filter((f) => f.createdAt === lastAt);
  const flagged = latest.filter((f) => !f.meta?.supported).length;
  return (
    <section className="panel-section" aria-labelledby="p2-sum">
      <SectionTitle id="p2-sum">Your summary</SectionTitle>
      <textarea
        className="textarea"
        rows={4}
        aria-labelledby="p2-sum"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setDraft(key, e.target.value);
        }}
        placeholder="Optional: summarize in your own words."
      />
      {r.aiOn && (
        <div className="row" style={{ marginTop: 6 }}>
          <GenerateButton label="Link each sentence to its source" disabled={!text.trim()} busy={g.busy === 'summary-check'} onClick={() => void g.run({ kind: 'summary-check', summary: text })} />
          {latest.length > 0 && <span className={`pill ${flagged ? 'pill-warn' : 'pill-ok'}`}>{flagged ? `${flagged} unsupported` : 'All supported'}</span>}
        </div>
      )}
      <GenerateSaid g={g} />
      {latest.map((f) => (
        <AiItem key={f.id} f={f} hideText>
          <div className={`small ${f.meta?.supported ? '' : 'flagged'}`}>{f.meta?.supported ? `✓ ${f.text}` : `⚑ ${f.text}`}</div>
        </AiItem>
      ))}
    </section>
  );
}
