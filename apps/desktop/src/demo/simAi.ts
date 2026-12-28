/**
 * Simulated AI for the prototype. Deterministic, local, no model and no
 * network: proposals come from authored seeds and simple text retrieval over
 * the document. Everything produced here is labelled "Simulated AI" in the
 * interface. Quotations are still checked against the document text, and the
 * visibility policy is applied before anything is generated.
 */
import type { AiRequest } from '@researchbase/domain/client';
import { locateQuote, pieceText, type PaperDocument } from '@researchbase/domain/document';
import { aiRequestAllowed, type AiContext } from '@researchbase/domain/policy/aiVisibility';
import type { AiFragment, Grounding, Id, ReaderState } from '@researchbase/domain/types';
import type { AiSeed } from './fixtures/papers';

export const SIM_MODEL = 'Simulated AI (prototype, no model)';

export interface GenContext {
  doc: PaperDocument;
  seed: AiSeed | undefined;
  reader: ReaderState;
  readerId: Id;
  ai: AiContext;
  existing: AiFragment[];
  newId: () => Id;
  now: string;
  /** Titles of other works, for comparisons and links. */
  neighbours: { id: Id; title: string; abstract: string }[];
  projects: { id: Id; name: string }[];
}

export type GenResult = { ok: true; fragments: AiFragment[]; notice?: string } | { ok: false; reason: string };

const STOP = new Set('the a an of to in and or for on with is are was were be by that this it as at from we our which their its can not than into these those has have had how what why does do when where who will would should could may might'.split(' '));

export function tokens(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((t) => t.length > 2 && !STOP.has(t));
}

export function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9(“"])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
}

function overlap(a: string[], b: Set<string>): number {
  if (a.length === 0) return 0;
  return a.filter((t) => b.has(t)).length / a.length;
}

/** Best supporting sentence among the given pieces, by token overlap. */
export function bestSentence(doc: PaperDocument, pieceIds: Id[], query: string): { pieceId: Id; text: string; score: number } | null {
  const q = tokens(query);
  let best: { pieceId: Id; text: string; score: number } | null = null;
  for (const p of doc.pieces) {
    if (!pieceIds.includes(p.id)) continue;
    for (const s of sentences(pieceText(p))) {
      const score = overlap(q, new Set(tokens(s)));
      if (!best || score > best.score) best = { pieceId: p.id, text: s, score };
    }
  }
  return best;
}

function frag(ctx: GenContext, partial: Omit<AiFragment, 'id' | 'workId' | 'readerId' | 'checked' | 'createdInMode' | 'model' | 'createdAt' | 'decision'> & Partial<Pick<AiFragment, 'decision'>>): AiFragment {
  return {
    id: ctx.newId(),
    workId: ctx.doc.workId,
    readerId: ctx.readerId,
    checked: false,
    createdInMode: ctx.reader.mode,
    model: SIM_MODEL,
    createdAt: ctx.now,
    decision: null,
    ...partial,
  };
}

function verifiedQuote(doc: PaperDocument, pieceId: Id, text: string): { pieceId: Id; text: string; verified: boolean } {
  return { pieceId, text, verified: locateQuote(doc, text, pieceId) !== null };
}

function allPieceIds(doc: PaperDocument): Id[] {
  return doc.pieces.map((p) => p.id);
}

function pieceLabel(doc: PaperDocument, pieceId: Id): string {
  const p = doc.pieces.find((x) => x.id === pieceId);
  if (!p) return 'unknown location';
  return `${p.kind === 'figure' ? p.number : `§${p.number || ''} ${p.title}`.trim()}, p. ${p.page}`;
}

export function generate(req: AiRequest, ctx: GenContext): GenResult {
  if (!ctx.ai.aiEnabled) return { ok: false, reason: 'AI is turned off. No request was made.' };
  const { doc, seed } = ctx;

  // Apply the visibility rule before retrieval or generation (P1-8).
  const requestPieces = piecesFor(req, ctx);
  if (requestPieces) {
    const v = aiRequestAllowed(requestPieces, ctx.ai, ctx.readerId);
    if (!v.visible) return { ok: false, reason: v.reason };
  }

  switch (req.kind) {
    case 'pass1-highlights':
    case 'standard-highlights': {
      if (!seed) return { ok: false, reason: 'No simulated suggestions exist for this paper.' };
      const out: AiFragment[] = [];
      let rejected = 0;
      const proposals = [...seed.highlights];
      // One deliberately altered proposal demonstrates that unverifiable quotes are rejected before display.
      const first = proposals[0];
      if (first) proposals.push({ ...first, quote: first.quote.replace(/\b(\w+)(\W*)$/, 'always$2') + ' (paraphrased)' });
      for (const h of proposals) {
        if (ctx.existing.some((f) => f.kind === 'highlight' && f.quote?.text === h.quote)) continue;
        const q = verifiedQuote(doc, h.pieceId, h.quote);
        if (!q.verified) {
          rejected++;
          continue;
        }
        out.push(frag(ctx, { kind: 'highlight', pieceIds: [h.pieceId], category: h.category, grounding: 'paper', text: h.quote, quote: q }));
      }
      return { ok: true, fragments: out, notice: rejected ? `${rejected} proposed highlight was rejected: its quotation is not in the paper.` : undefined };
    }
    case 'pass1-background': {
      if (!seed) return { ok: false, reason: 'No simulated suggestions exist for this paper.' };
      return {
        ok: true,
        fragments: seed.background
          .filter((b) => !ctx.existing.some((f) => f.kind === 'background' && f.meta?.term === b.term))
          .map((b) =>
            frag(ctx, { kind: 'background', pieceIds: allPieceIds(doc), grounding: 'background', text: b.definition, meta: { term: b.term, pointer: b.pointer, pointerKind: b.pointerKind, needed: b.neededBeforePass2, bgId: b.id } }),
          ),
      };
    }
    case 'pass1-fivecs': {
      if (!seed) return { ok: false, reason: 'No simulated suggestions exist for this paper.' };
      return {
        ok: true,
        fragments: (Object.keys(seed.fiveCs) as (keyof AiSeed['fiveCs'])[]).map((c) =>
          frag(ctx, { kind: 'five-c', pieceIds: allPieceIds(doc), grounding: c === 'correctness' || c === 'clarity' ? 'interpretation' : 'paper', text: seed.fiveCs[c], meta: { c } }),
        ),
      };
    }
    case 'pass1-plan': {
      if (!seed) return { ok: false, reason: 'No simulated suggestions exist for this paper.' };
      return { ok: true, fragments: seed.plan.map((p, i) => frag(ctx, { kind: 'plan', pieceIds: allPieceIds(doc), grounding: 'interpretation', text: p, meta: { order: i } })) };
    }
    case 'pass2-question': {
      const ladder = seed?.ladder[req.pieceId] ?? [];
      const asked = ctx.existing.filter((f) => f.kind === 'question' && f.pieceIds[0] === req.pieceId).length;
      const next = ladder[asked];
      if (!next) {
        // Fall back to a reading-plan question, then to a generic rung.
        const piece = doc.pieces.find((p) => p.id === req.pieceId);
        const generic = ['What problem does this part address?', 'Why is it hard?', 'What is the key idea?', 'What evidence supports it?', 'What does it assume?'][asked % 5]!;
        return { ok: true, fragments: [frag(ctx, { kind: 'question', pieceIds: [req.pieceId], grounding: 'interpretation', text: `${generic} (${piece?.title ?? 'this piece'})`, meta: { rung: 'generic', idx: asked } })] };
      }
      return { ok: true, fragments: [frag(ctx, { kind: 'question', pieceIds: [req.pieceId], grounding: 'interpretation', text: next.question, meta: { rung: next.rung, idx: asked } })] };
    }
    case 'pass2-feedback': {
      const q = ctx.existing.find((f) => f.id === req.questionId);
      const idx = Number(q?.meta?.idx ?? 0);
      const rung = seed?.ladder[req.pieceId]?.[idx];
      const answerTokens = new Set(tokens(req.answer));
      if (!rung) {
        const best = bestSentence(doc, [req.pieceId], req.answer);
        return {
          ok: true,
          fragments: [frag(ctx, { kind: 'feedback', pieceIds: [req.pieceId], grounding: best && best.score > 0.3 ? 'paper' : 'unverified', text: best && best.score > 0.3 ? 'Your answer matches this passage.' : 'No passage clearly supports this answer. Compare it with the text yourself.', quote: best ? verifiedQuote(doc, best.pieceId, best.text) : undefined, meta: { questionId: req.questionId } })],
        };
      }
      const hit = rung.expected.filter((t) => tokens(t).some((x) => answerTokens.has(x)));
      const missed = rung.expected.filter((t) => !hit.includes(t));
      const text =
        req.answer.trim().length < 3
          ? 'No answer was written, so nothing was compared.'
          : `${hit.length ? `Right: you mention ${hit.join(', ')}.` : 'Your answer does not mention the key points the paper makes here.'}${missed.length ? ` Missed: ${missed.join(', ')}.` : ' Nothing important missed.'} The paper says:`;
      return { ok: true, fragments: [frag(ctx, { kind: 'feedback', pieceIds: [req.pieceId], grounding: 'paper', text, quote: verifiedQuote(doc, req.pieceId, rung.supportQuote), meta: { questionId: req.questionId, hits: hit.length, total: rung.expected.length } })] };
    }
    case 'ask': {
      const best = bestSentence(doc, req.pieceIds, req.question);
      const out: AiFragment[] = [];
      if (best && best.score >= 0.25) {
        out.push(frag(ctx, { kind: 'answer', pieceIds: [best.pieceId], grounding: 'paper', text: `From ${pieceLabel(doc, best.pieceId)}:`, quote: verifiedQuote(doc, best.pieceId, best.text), meta: { question: req.question } }));
      } else {
        out.push(frag(ctx, { kind: 'answer', pieceIds: req.pieceIds, grounding: 'unverified', text: 'No passage in the sections you have read answers this directly. Treat any answer as unverified.', meta: { question: req.question } }));
      }
      const term = seed?.background.find((b) => req.question.toLowerCase().includes(b.term.toLowerCase().split(' ')[0]!));
      if (term) out.push(frag(ctx, { kind: 'answer', pieceIds: req.pieceIds, grounding: 'background', text: `Background, not from this paper: ${term.term}. ${term.definition}`, meta: { question: req.question, pointer: term.pointer } }));
      return { ok: true, fragments: out };
    }
    case 'contextual': {
      const sel = req.selection.trim();
      const pieceSentences = sentences(pieceText(doc.pieces.find((p) => p.id === req.pieceId) ?? doc.pieces[0]!));
      const pick = (pred: (s: string) => boolean) => pieceSentences.find(pred);
      let text = '';
      let quote: string | undefined;
      let grounding: Grounding = 'interpretation';
      switch (req.action) {
        case 'explain':
          text = `In plain terms: the selected passage ${sel.length > 80 ? 'makes the point' : `“${sel}” means`} that ${simplify(sel)}. This is an interpretation; check it against the passage.`;
          quote = pick((s) => s.includes(sel.slice(0, 30))) ?? pieceSentences[0];
          break;
        case 'walkthrough':
          text = `Step by step: ${pieceSentences.slice(0, 3).map((s, i) => `(${i + 1}) ${s}`).join(' ')}`;
          grounding = 'paper';
          quote = pieceSentences[0];
          break;
        case 'assumption':
          quote = pick((s) => /assum|stationar|known|given|suppose|we take/i.test(s));
          text = quote ? 'An assumption this part relies on:' : 'No explicit assumption is stated here. Implicit assumptions cannot be verified by quotation; consider them yourself.';
          grounding = quote ? 'paper' : 'unverified';
          break;
        case 'evidence':
          quote = pick((s) => /\d/.test(s) && /(improv|reduc|increas|measur|observ|%|percent|times)/i.test(s));
          text = quote ? 'The evidence offered nearby:' : 'This part states no measured evidence. Look in the evaluation.';
          grounding = quote ? 'paper' : 'unverified';
          break;
        case 'limits':
          quote = pick((s) => /(limit|only|not|cannot|fail|however|but)/i.test(s));
          text = quote ? 'A possible limit, quoted from the paper:' : 'No limitation is stated here. Possible limits are your judgement.';
          grounding = quote ? 'paper' : 'interpretation';
          break;
        case 'question':
          text = `Question for you: if “${sel.slice(0, 90)}${sel.length > 90 ? '…' : ''}” were false, which result in the paper would change?`;
          break;
        case 'compare': {
          const n = ctx.neighbours[0];
          text = n
            ? `Compared with “${n.title}”: that paper’s abstract says “${sentences(n.abstract)[0] ?? n.abstract}”. Whether they agree needs your reading; the neighbour’s full text is not available here, so no comparison of details was made.`
            : 'No neighbouring paper in your library to compare with.';
          grounding = 'unverified';
          break;
        }
      }
      return {
        ok: true,
        fragments: [frag(ctx, { kind: 'explanation', pieceIds: [req.pieceId], grounding, text, quote: quote ? verifiedQuote(doc, req.pieceId, quote) : undefined, meta: { action: req.action, selection: sel.slice(0, 200) } })],
      };
    }
    case 'summary-check': {
      const read = Object.entries(ctx.reader.pieces).filter(([, s]) => s !== 'unread').map(([id]) => id);
      const scope = ctx.reader.mode === 'pass2' ? read : allPieceIds(doc);
      const out = sentences(req.summary.endsWith('.') ? req.summary : `${req.summary}.`).map((s, i) => {
        const best = bestSentence(doc, scope, s);
        const universal = /\b(every|all|always|never|none|any)\b/i.test(s) && !(best && /\b(every|all|always|never|none|any)\b/i.test(best.text));
        const supported = !!best && best.score >= 0.35 && !universal;
        return frag(ctx, {
          kind: 'summary-check',
          pieceIds: best ? [best.pieceId] : scope,
          grounding: supported ? 'paper' : 'unverified',
          text: supported ? s : `${s} — ${universal ? 'the paper does not support this generalization.' : 'no supporting passage found.'}`,
          quote: best ? verifiedQuote(doc, best.pieceId, best.text) : undefined,
          meta: { supported, index: i, sentence: s },
        });
      });
      return { ok: true, fragments: out };
    }
    case 'neighbour':
      return { ok: false, reason: 'The demonstration has no comparison with a neighbour. Compare the two yourself.' };
    case 'rebuild-hint': {
      const used = ctx.reader.pass3.hintsUsed;
      const items = seed?.rebuildChecklist.leftOut ?? [];
      const item = items[used % Math.max(1, items.length)];
      const text = item ? `Hint (not the answer): your rebuild should say something about ${lowerFirst(item)}. What would you need to know, and where would it come from?` : 'Hint: state each assumption your argument needs, then ask whether the paper justified it.';
      return { ok: true, fragments: [frag(ctx, { kind: 'rebuild-hint', pieceIds: allPieceIds(doc), grounding: 'interpretation', text })] };
    }
    case 'rebuild-compare': {
      const rb = new Set(tokens(ctx.reader.pass3.rebuild));
      const leftOut = (seed?.rebuildChecklist.leftOut ?? []).filter((x) => overlap(tokens(x), rb) < 0.34);
      const added = sentences(ctx.reader.pass3.rebuild).filter((s) => (bestSentence(doc, allPieceIds(doc), s)?.score ?? 0) < 0.2);
      const notChallenged = seed?.rebuildChecklist.notChallenged ?? [];
      const out: AiFragment[] = [
        ...leftOut.map((t) => frag(ctx, { kind: 'rebuild-compare', pieceIds: allPieceIds(doc), grounding: 'interpretation', text: t, meta: { list: 'left-out' } })),
        ...added.map((t) => frag(ctx, { kind: 'rebuild-compare', pieceIds: allPieceIds(doc), grounding: 'interpretation', text: t, meta: { list: 'added' } })),
        ...notChallenged.map((t) => frag(ctx, { kind: 'rebuild-compare', pieceIds: allPieceIds(doc), grounding: 'interpretation', text: t, meta: { list: 'not-challenged' } })),
      ];
      return { ok: true, fragments: out };
    }
    case 'nuggets':
      return {
        ok: true,
        fragments: (seed?.nuggets ?? []).map((n, i) => frag(ctx, { kind: 'nugget', pieceIds: [n.pieceId], grounding: 'paper', text: n.text, quote: verifiedQuote(doc, n.pieceId, n.quote), meta: { nuggetKind: n.kind, index: i } })),
      };
    case 'links': {
      const accepted = ctx.existing.filter((f) => f.kind === 'nugget' && (f.decision === 'accepted' || f.decision === 'edited'));
      if (accepted.length === 0) return { ok: false, reason: 'Keep at least one nugget first; links are suggested from kept nuggets.' };
      const rejected = new Set(ctx.existing.filter((f) => f.kind === 'link' && f.decision === 'rejected').map((f) => `${f.meta?.nuggetId}|${f.meta?.targetId}`));
      const out: AiFragment[] = [];
      for (const n of accepted) {
        const targets = [
          ...ctx.projects.map((p) => ({ target: p.id, label: p.name, relation: 'fits', side: 'project' })),
          ...ctx.neighbours.slice(0, 2).map((w, i) => ({ target: w.id, label: w.title, relation: i === 0 ? 'extends' : 'contradicts', side: 'paper' })),
        ];
        for (const t of targets.slice(0, 3)) {
          if (rejected.has(`ng-${n.id}|${t.target}`)) continue; // rejected links are remembered and not suggested again
          out.push(frag(ctx, { kind: 'link', pieceIds: n.pieceIds, grounding: 'interpretation', text: `“${n.text}” ${t.relation === 'fits' ? 'fits project' : t.relation} “${t.label}”.`, quote: n.quote, meta: { nuggetId: `ng-${n.id}`, targetId: t.target, targetKind: t.side === 'project' ? 'project' : 'work', targetName: t.label, relation: t.relation } }));
        }
      }
      return { ok: true, fragments: out };
    }
    case 'open-problems':
      return {
        ok: true,
        fragments: (seed?.openProblems ?? []).map((p) => {
          const n = seed?.nuggets[p.nuggetIndex];
          return frag(ctx, { kind: 'open-problem', pieceIds: n ? [n.pieceId] : allPieceIds(doc), grounding: 'interpretation', text: p.title, quote: n ? verifiedQuote(doc, n.pieceId, n.quote) : undefined, meta: { why: p.why } });
        }),
      };
    case 'handout': {
      const kept = ctx.existing.filter((f) => f.kind === 'nugget' && f.decision !== 'rejected' && f.decision !== null);
      const probs = ctx.existing.filter((f) => f.kind === 'open-problem' && f.decision !== 'rejected' && f.decision !== null);
      const lines = [
        `# Handout: ${doc.workId}`,
        '',
        '## Key points',
        ...(kept.length ? kept : ctx.existing.filter((f) => f.kind === 'nugget')).map((n) => `- ${n.text} — “${n.quote?.text ?? ''}” (${pieceLabel(doc, n.pieceIds[0] ?? '')})`),
        '',
        '## Discussion questions',
        ...(probs.length ? probs : ctx.existing.filter((f) => f.kind === 'open-problem')).map((p, i) => `${i + 1}. ${p.text}: ${String(p.meta?.why ?? '')} What would convince you either way?`),
      ];
      return { ok: true, fragments: [frag(ctx, { kind: 'handout', pieceIds: allPieceIds(doc), grounding: 'interpretation', text: lines.join('\n') })] };
    }
    case 'critical': {
      if (!seed) return { ok: false, reason: 'No simulated suggestions exist for this paper.' };
      return {
        ok: true,
        fragments: [
          ...seed.critical.strengths.map((s) => frag(ctx, { kind: 'review', pieceIds: [s.pieceId], grounding: 'paper', text: s.text, quote: verifiedQuote(doc, s.pieceId, s.quote), meta: { side: 'strength' } })),
          ...seed.critical.weaknesses.map((s) => frag(ctx, { kind: 'review', pieceIds: [s.pieceId], grounding: 'paper', text: s.text, quote: verifiedQuote(doc, s.pieceId, s.quote), meta: { side: 'weakness' } })),
          ...seed.critical.questions.map((q) => frag(ctx, { kind: 'review', pieceIds: allPieceIds(doc), grounding: 'interpretation', text: q, meta: { side: 'question' } })),
        ],
      };
    }
  }
}

/** Pieces a request depends on, for the policy check. Null when the request is paper-wide by design (Pass 1 / Pass 3 tools). */
function piecesFor(req: AiRequest, ctx: GenContext): Id[] | null {
  switch (req.kind) {
    case 'pass2-question':
    case 'pass2-feedback':
      return [req.pieceId];
    case 'contextual':
      return [req.pieceId];
    case 'ask':
      return req.pieceIds;
    case 'summary-check':
      return ctx.reader.mode === 'pass2' ? Object.entries(ctx.reader.pieces).filter(([, s]) => s !== 'unread').map(([id]) => id) : null;
    default:
      // Paper-wide generators are only offered outside Pass 2; inside Pass 2 they
      // depend on every piece, so the rule withholds them until all are read.
      return ctx.reader.mode === 'pass2' ? allPieceIds(ctx.doc) : null;
  }
}

function simplify(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  const short = t.length > 140 ? `${t.slice(0, 140)}…` : t;
  return lowerFirst(short.replace(/^(we|this paper|the paper)\s+/i, 'the authors '));
}

function lowerFirst(s: string): string {
  return s ? s[0]!.toLowerCase() + s.slice(1) : s;
}
