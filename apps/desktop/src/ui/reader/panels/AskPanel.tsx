import { useState } from 'react';
import { Send } from 'lucide-react';
import { threadsOf } from '@researchbase/domain/ai/thread';
import { isMarkedRead } from '@researchbase/domain/policy/aiVisibility';
import type { Id } from '@researchbase/domain/types';
import { SectionTitle } from '../../components/bits';
import { pieceName, useReader, useVisibleFragments } from '../context';
import { useGenerate } from '../useGenerate';
import { saveQa } from '../saveNote';
import { AiItem, GenerateSaid, LabelsMean, Locked, SaveNote } from './AiItem';
import { isRemote } from '../../../remote/remoteCore';
import { keys } from '../../platformKeys';

/** Ask the paper. In Pass 2 only pieces marked as read are searched. */
export function AskPanel() {
  const r = useReader();
  const answers = useVisibleFragments((f) => f.kind === 'answer');
  const pieces = r.units;
  const scope = r.reader.mode === 'pass2' ? pieces.filter((p) => isMarkedRead(r.reader.pieces[p.id])) : pieces;
  if (!r.aiOn) {
    return (
      <div className="guide">
        <section className="panel-section">
          <Locked>{r.aiOffReason ?? 'AI is off.'} Search the paper with {keys('Ctrl+F')} instead.</Locked>
        </section>
      </div>
    );
  }
  const pieceIds = scope.map((p) => p.id);
  return (
    <div className="guide">
      <section className="panel-section">
        <SectionTitle>Ask this paper</SectionTitle>
        <p className="small muted">
          {r.reader.mode === 'pass2'
            ? `Searches only the ${scope.length} piece(s) you have marked as read: ${scope.map((p) => pieceName(p)).join(', ') || 'none yet'}.`
            : 'Answers quote the paper. Anything not found in the text is marked unverified.'}
        </p>
        <LabelsMean />
        <Question label="Question about this paper" placeholder="e.g. How often is the model retrained?" button="Ask" pieceIds={pieceIds} />
      </section>
      {threadsOf(answers).reverse().map((thread) => (
        <section key={thread.key} className="panel-section" aria-label={`Conversation: ${thread.turns[0]!.question}`}>
          {thread.turns.map(({ key, question, answers: list }) => (
            <div key={key}>
              <div className="ask-q">{question}</div>
              {list.map((f) => (
                <AiItem key={f.id} f={f} />
              ))}
              <SaveNote save={() => saveQa(r, list[0]!.pieceIds[0] ?? pieces[0]?.id ?? '', { question, answers: list })} />
            </div>
          ))}
          {isRemote(r.core) && <Question label="Follow-up question" placeholder="Ask further about this" button="Ask further" pieceIds={pieceIds} after={thread.turns.at(-1)!.answers[0]!.id} />}
        </section>
      ))}
    </div>
  );
}

/** A question and its own state; `after` is the answer it follows on. */
function Question({ label, placeholder, button, pieceIds, after }: { label: string; placeholder: string; button: string; pieceIds: Id[]; after?: Id }) {
  const g = useGenerate();
  const [q, setQ] = useState('');
  return (
    <>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!q.trim()) return;
          const asked = q;
          // The question stays until it is answered; what was typed meanwhile stays too.
          void g.run({ kind: 'ask', pieceIds, question: q.trim(), ...(after ? { after } : {}) }).then((res) => res.ok && setQ((now) => (now === asked ? '' : now)));
        }}
      >
        <input className="input grow" aria-label={label} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} disabled={pieceIds.length === 0} />
        <button type="submit" className="btn btn-sm btn-ai" disabled={!q.trim() || !!g.busy || pieceIds.length === 0}>
          <Send size={13} aria-hidden /> {button}
        </button>
      </form>
      <GenerateSaid g={g} />
    </>
  );
}
