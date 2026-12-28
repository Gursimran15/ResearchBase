import type { AiRequest } from '../client';
import type { AiFragment, Grounding, Id } from '../types';
import type { Method, MethodCategory } from './method';
import type { Span } from './pieces';
import { digest, givesAway, HINT, NOTHING_GIVEN, RELATIONS, type Given } from './pass3';
import { quoteIn, type QuoteFinder } from './quotes';

/** What is kept of an answer, before it has an identifier, a date and a reader. */
export type Draft = Pick<AiFragment, 'kind' | 'pieceIds' | 'grounding' | 'text'> & Partial<Pick<AiFragment, 'category' | 'quote' | 'meta'>> & {
  /** Where it names what it is made of, the other papers and projects of that; otherwise those of the whole request (review M36-01). */
  about?: Id[];
};

export interface AnswerContext {
  /** The parts whose text was sent: an answer depends on all of them (READ-MODE-03, review P1-8). */
  pieceIds: Id[];
  /** The places of the text that were sent: a quotation counts only from there (review M32-04). */
  sent: readonly Span[];
  finder: QuoteFinder;
  method: Method;
  existing: readonly AiFragment[];
  sentences?: readonly string[];
  rung?: { id: string; idx: number };
  /** What was in the request beside the paper, by its numbers. */
  given?: Given;
  /** The text of the other paper, where it is here: a passage of it has its place. */
  other?: { finder: QuoteFinder; versionId: Id; spans: readonly Span[] };
}

type Item = Record<string, unknown>;
const MAX_ITEMS = 60;
const MAX_TEXT = 4_000;
/** Control characters, and those that hide text or turn its direction. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** What a model wrote, as plain text of bounded length. It is never anything else (REQ-AI-08). */
const text = (v: unknown, max = MAX_TEXT): string => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(HIDDEN, '').trim().slice(0, max) : '');

/**
 * What a model or a document wrote, as it is taken into words of one's own. Those reach an export and may be opened in a
 * program that loads pictures and follows tags: the two begin with a space inside and are words (review M32-06).
 */
export const asWords = (s: string): string => s.replace(/!(?=\[)/g, '! ').replace(/<(?=[a-z/!?])/gi, '< ');

/** Without what a model thought aloud. One step through the text, however many beginnings have no end (review M32-01). */
function spoken(raw: string): string {
  let out = '';
  let from = 0;
  let inside = false;
  for (const m of raw.matchAll(/<(\/?)think(?:ing)?>/gi)) {
    if (!m[1] && !inside) {
      out += raw.slice(from, m.index);
      from = m.index;
      inside = true;
    } else if (m[1] && inside) {
      from = m.index + m[0].length;
      inside = false;
    }
  }
  return out + raw.slice(from);
}

/** The items of an answer; null when it has no readable form. Models think aloud, fence their JSON and add a word. */
export function itemsOf(raw: string): Item[] | null {
  const s = spoken(raw);
  const from = s.search(/[{[]/);
  if (from < 0) return null;
  let to = s.length;
  for (let tries = 0; tries < 20; tries++) {
    to = Math.max(s.lastIndexOf('}', to - 1), s.lastIndexOf(']', to - 1));
    if (to <= from) return null;
    try {
      const v = JSON.parse(s.slice(from, to + 1)) as unknown;
      const list = Array.isArray(v) ? v : Array.isArray((v as Item).items) ? ((v as Item).items as unknown[]) : [v];
      return list.filter((x): x is Item => !!x && typeof x === 'object' && !Array.isArray(x)).slice(0, MAX_ITEMS);
    } catch {
      // Words with a bracket in them follow the object: up to the bracket before.
    }
  }
  return null;
}

function about(req: AiRequest): NonNullable<AiFragment['meta']> {
  if (req.kind === 'ask') return { question: req.question.trim().slice(0, 1_000) };
  if (req.kind === 'contextual') {
    const at = req.region;
    return { action: req.action, selection: req.selection.trim().slice(0, 200), ...(at ? { regionPage: at.page, region: [at.rect.x, at.rect.y, at.rect.w, at.rect.h].map((n) => Math.round(n * 1e4) / 1e4).join(' ') } : {}) };
  }
  return {};
}

/**
 * An answer as the application takes it (REQ-AI-05, REQ-AI-06). The application, not the model, says what is from the
 * paper: only what has a quotation found in the parts that were sent. `notice` tells what was left out.
 */
export function readAnswer(req: AiRequest, raw: string, c: AnswerContext): { ok: true; drafts: Draft[]; notice?: string } | { ok: false; reason: string } {
  const items = itemsOf(raw);
  if (!items) {
    // A free question answered in plain words is still an answer, of which nothing is confirmed.
    const plain = text(spoken(raw));
    if (plain && (req.kind === 'ask' || req.kind === 'contextual')) {
      return { ok: true, drafts: [{ kind: req.kind === 'ask' ? 'answer' : 'explanation', pieceIds: c.pieceIds, grounding: 'unverified', text: plain, meta: about(req) }], notice: 'The model answered without quotations, so nothing in its answer is confirmed.' };
    }
    return { ok: false, reason: 'The model’s answer did not have the form ResearchBase asked for, so nothing was taken from it. Try again, or choose another model in Settings.' };
  }
  const quoteOf = (i: Item): { quote?: NonNullable<AiFragment['quote']>; pieceIds: Id[] } => {
    const given = text(i.quote, 2_000);
    if (!given) return { pieceIds: [] };
    const at = c.finder.find(given, c.sent);
    return at
      ? { quote: { pieceId: `page-${at.page}`, text: at.text, verified: true, at: { page: at.page, start: at.start, end: at.end } }, pieceIds: at.pieceIds }
      : { quote: { pieceId: '', text: given, verified: false }, pieceIds: [] };
  };
  const ground = (i: Item, quote: AiFragment['quote']): Grounding => {
    if (quote && !quote.verified) return 'unverified';
    const basis = text(i.basis, 40).toLowerCase();
    // Nothing in the text can confirm what was read off a picture.
    if (basis === 'picture') return 'unverified';
    if (basis === 'background') return text(i.source) ? 'background' : 'interpretation';
    if (basis === 'interpretation') return 'interpretation';
    return quote ? 'paper' : 'unverified';
  };
  const drafts: Draft[] = [];
  const statement = (i: Item, kind: Draft['kind'], meta: NonNullable<AiFragment['meta']>) => {
    const t = text(i.text);
    if (!t) return;
    const { quote } = quoteOf(i);
    const source = text(i.source, 300);
    const seen = req.kind === 'contextual' && !!req.region && text(i.basis, 40).toLowerCase() === 'picture';
    drafts.push({ kind, pieceIds: c.pieceIds, grounding: ground(i, quote), text: t, ...(quote ? { quote } : {}), meta: { ...meta, ...(source ? { source } : {}), ...(seen ? { seen } : {}) } });
  };
  let refused = 0;
  const given = c.given ?? NOTHING_GIVEN;
  /** What a number in the answer names; nothing, where it was not in the request. */
  const named = <T>(list: readonly T[], n: unknown): T | undefined => (/^\d{1,4}$/.test(text(n, 10)) ? list[Number(n) - 1] : undefined);

  switch (req.kind) {
    case 'pass1-highlights':
    case 'standard-highlights': {
      const there = new Set(c.existing.filter((f) => f.kind === 'highlight').map((f) => f.quote?.text));
      for (const i of items) {
        const { quote, pieceIds } = quoteOf(i);
        const category = text(i.category, 40).toLowerCase() as MethodCategory;
        if (!quote?.verified || !Object.hasOwn(c.method.categories, category)) {
          refused++;
          continue;
        }
        if (there.has(quote.text)) continue;
        there.add(quote.text);
        // The paper's own words: they say nothing of other parts than those they stand in.
        drafts.push({ kind: 'highlight', category, pieceIds, grounding: 'paper', text: quote.text, quote });
      }
      break;
    }
    case 'pass1-background': {
      const there = new Set(c.existing.filter((f) => f.kind === 'background').map((f) => f.meta?.bgId));
      for (const i of items) {
        const term = text(i.term, 200);
        const t = text(i.text);
        const bgId = `bg-${term.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}`;
        if (!t || bgId === 'bg-' || there.has(bgId)) continue;
        there.add(bgId);
        const pointer = text(i.pointer, 300);
        const kind = text(i.pointerKind, 40).toLowerCase();
        const pointerKind = ['definition', 'tutorial', 'code', 'dataset', 'talk'].includes(kind) ? kind : 'definition';
        drafts.push({ kind: 'background', pieceIds: c.pieceIds, grounding: pointer ? 'background' : 'interpretation', text: t, meta: { term, bgId, pointer, pointerKind, needed: i.needed === true } });
      }
      break;
    }
    case 'pass1-fivecs': {
      const open = new Set(['category', 'context', 'correctness', 'contributions', 'clarity']);
      for (const i of items) {
        const which = text(i.c, 40).toLowerCase();
        if (open.delete(which)) statement(i, 'five-c', { c: which });
      }
      break;
    }
    case 'pass1-plan':
      items.slice(0, 12).forEach((i, order) => {
        const t = text(i.text, 500);
        if (t) drafts.push({ kind: 'plan', pieceIds: c.pieceIds, grounding: 'interpretation', text: t, meta: { order } });
      });
      break;
    case 'pass2-question': {
      const t = text(items[0]?.text, 1_000);
      if (t) drafts.push({ kind: 'question', pieceIds: c.pieceIds, grounding: 'interpretation', text: t, meta: { rung: c.rung?.id ?? 'generic', idx: c.rung?.idx ?? 0 } });
      break;
    }
    case 'pass2-feedback': {
      // What was compared stays with the comparison (REQ-AI-07).
      const answer = text(req.answer);
      for (const i of items) {
        const side = text(i.side, 20).toLowerCase();
        if (side === 'right' || side === 'missed') statement(i, 'feedback', { side, questionId: req.questionId, ...(answer ? { answer } : {}) });
      }
      break;
    }
    case 'ask':
      for (const i of items) statement(i, 'answer', about(req));
      break;
    case 'contextual':
      for (const i of items) statement(i, 'explanation', about(req));
      break;
    case 'summary-check':
      // One for each sentence, also where the model said nothing: silence is not support.
      (c.sentences ?? []).forEach((s, k) => {
        const i = items.find((x) => Number(x.n) === k + 1);
        const quote = i ? quoteOf(i).quote : undefined;
        const supported = i?.supported === true && quote?.verified === true;
        const why = !i ? 'the model did not check this sentence' : quote && !quote.verified ? 'the passage given for it is not in the paper' : text(i.text, 500) || 'no supporting passage was given';
        drafts.push({ kind: 'summary-check', pieceIds: c.pieceIds, grounding: supported ? 'paper' : 'unverified', text: supported ? s : `${s} (${why})`, ...(quote ? { quote } : {}), meta: { supported, index: k, sentence: s } });
      });
      break;
    case 'critical':
      for (const i of items) {
        const side = text(i.side, 20).toLowerCase();
        if (side === 'question') statement({ ...i, basis: 'interpretation' }, 'review', { side });
        else if (side === 'strength' || side === 'weakness') statement(i, 'review', { side });
      }
      break;
    case 'rebuild-hint': {
      const t = text(items[0]?.text);
      if (!t) break;
      if (t.length > HINT.chars || givesAway(t, c.finder.text(), given.rebuild)) return { ok: false, reason: 'The model gave away a part of the answer instead of a hint, so it is not shown. Ask again, or go on without one.' };
      drafts.push({ kind: 'rebuild-hint', pieceIds: c.pieceIds, grounding: 'interpretation', text: t });
      break;
    }
    case 'rebuild-compare': {
      const of = given.rebuildOf;
      const cut = digest(given.rebuild) !== of;
      for (const i of items) {
        const list = text(i.side, 20).toLowerCase();
        if (list === 'left-out') statement({ ...i, basis: 'paper' }, 'rebuild-compare', { list, of, ...(cut ? { cut } : {}) });
        else if (list === 'not-challenged') statement(text(i.quote) ? i : { ...i, basis: 'interpretation' }, 'rebuild-compare', { list, of, ...(cut ? { cut } : {}) });
        else if (list === 'added') {
          // Quoted from the rebuild: that the paper does not say it, nobody can quote.
          const t = text(i.text);
          const yours = quoteIn(given.rebuild, text(i.quote, 2_000));
          if (t) drafts.push({ kind: 'rebuild-compare', pieceIds: c.pieceIds, grounding: yours ? 'interpretation' : 'unverified', text: t, meta: { list, of, ...(cut ? { cut } : {}), ...(yours ? { yours } : {}) } });
        }
      }
      break;
    }
    case 'nuggets': {
      const there = new Set([...c.existing.filter((f) => f.kind === 'nugget').map((f) => f.quote?.text), ...given.nuggets.map((n) => n.quote)]);
      for (const i of items) {
        const { quote } = quoteOf(i);
        const kind = text(i.kind, 20).toLowerCase();
        const t = text(i.text, 1_000);
        if (!quote?.verified || !t || !['claim', 'method', 'idea'].includes(kind)) {
          refused++;
          continue;
        }
        if (there.has(quote.text)) continue;
        there.add(quote.text);
        drafts.push({ kind: 'nugget', pieceIds: c.pieceIds, grounding: 'paper', text: t, quote, meta: { nuggetKind: kind } });
      }
      break;
    }
    case 'links': {
      const key = (m: AiFragment['meta']) => [m?.nuggetId, m?.targetId, m?.relation].join(' ');
      // One the reader refused is not proposed again, whatever the model says (READ-PTHR-06).
      const there = new Set(c.existing.filter((f) => f.kind === 'link').map((f) => key(f.meta)));
      for (const i of items) {
        const nugget = named(given.nuggets, i.n);
        const target = named(given.targets, i.to);
        const relation = text(i.relation, 20).toLowerCase();
        const quoted = target && quoteIn(target.text, text(i.quote, 2_000));
        const t = text(i.text, 1_000);
        if (!nugget || !target || !quoted || !t || !(RELATIONS[target.kind] as readonly string[]).includes(relation)) {
          refused++;
          continue;
        }
        const meta = { nuggetId: nugget.id, targetKind: target.kind, targetId: target.id, targetName: target.name, relation, there: quoted };
        if (there.has(key(meta))) continue;
        there.add(key(meta));
        drafts.push({ kind: 'link', pieceIds: c.pieceIds, grounding: 'interpretation', text: t, meta, about: both(nugget, target) });
      }
      break;
    }
    case 'neighbour': {
      const target = given.targets[0];
      const key = (relation: unknown, there: unknown, here: unknown) => JSON.stringify([target?.id, relation, there, here]);
      const had = new Set(c.existing.filter((f) => f.kind === 'link' && f.meta?.nuggetId === undefined && f.meta?.targetId === target?.id).map((f) => key(f.meta!.relation, f.meta!.there, f.quote?.text)));
      for (const i of items) {
        const { quote } = quoteOf(i);
        const relation = text(i.relation, 20).toLowerCase();
        const t = text(i.text, 1_000);
        // From what was sent of the other paper, and where its text is here, at one place in it.
        const said = target && quoteIn(target.text, text(i.other, 2_000));
        const at = said && c.other ? c.other.finder.find(said, c.other.spans) : null;
        if (!target || !quote?.verified || !said || (c.other && !at) || !t || !(RELATIONS.work as readonly string[]).includes(relation)) {
          refused++;
          continue;
        }
        const there = at?.text ?? said;
        if (had.has(key(relation, there, quote.text))) continue;
        had.add(key(relation, there, quote.text));
        drafts.push({
          kind: 'link', pieceIds: c.pieceIds, grounding: 'interpretation', text: t, quote, about: both(target),
          meta: { targetKind: 'work', targetId: target.id, targetName: target.name, relation, there, ...(at ? { thereVersion: c.other!.versionId, therePage: at.page, thereStart: at.start, thereEnd: at.end } : {}) },
        });
      }
      break;
    }
    case 'open-problems': {
      const there = new Set([...c.existing.filter((f) => f.kind === 'open-problem').map((f) => f.text), ...given.problems.map((p) => p.title)].map((s) => s.toLowerCase()));
      for (const i of items) {
        const nugget = named(given.nuggets, i.n);
        const gap = named(given.gaps, i.gap);
        const t = text(i.text, 300);
        const why = text(i.why, 1_000);
        if (!nugget || !gap || !t || !why) {
          refused++;
          continue;
        }
        if (there.has(t.toLowerCase())) continue;
        there.add(t.toLowerCase());
        drafts.push({ kind: 'open-problem', pieceIds: c.pieceIds, grounding: 'interpretation', text: t, meta: { why, nuggetId: nugget.id, from: gap.from }, about: both(nugget, gap) });
      }
      break;
    }
    case 'handout': {
      // A wording the reader uses stays the one for its point, until they take it back.
      const used = new Set(c.existing.filter((f) => f.kind === 'handout' && (f.decision === 'accepted' || f.decision === 'edited')).map((f) => `${String(f.meta?.forId)} ${String(f.meta?.of)}`));
      const done = new Set<Id>();
      for (const i of items) {
        const point = named(given.nuggets, i.n);
        const problem = named(given.problems, i.p);
        const t = text(i.text, 1_000);
        const forId = point && !problem ? point.id : problem && !point ? problem.id : undefined;
        if (!forId || !t || done.has(forId)) {
          refused++;
          continue;
        }
        done.add(forId);
        const of = digest((point ? point.text : problem!.title).trim());
        if (used.has(`${forId} ${of}`)) continue;
        drafts.push({ kind: 'handout', pieceIds: c.pieceIds, grounding: 'interpretation', text: t, meta: { forId, part: point ? 'point' : 'question', of }, about: both(point ?? problem!) });
      }
      break;
    }
    default:
      return { ok: false, reason: 'This is not available in this version. Choose another action.' };
  }
  if (!drafts.length && !refused) {
    const more = ['pass1-highlights', 'standard-highlights', 'pass1-background', 'nuggets', 'links', 'open-problems', 'handout'].includes(req.kind);
    if (req.kind === 'neighbour') return { ok: false, reason: 'The model found no passages that show how the two are related, or none that are new. That says nothing about the parts that were not sent. Choose other parts to send.' };
    return { ok: false, reason: more ? 'The model proposed nothing new.' : 'The model’s answer contained nothing that could be used.' };
  }
  return { ok: true, drafts, ...(refused ? { notice: `${refused} ${(LEFT_OUT[req.kind] ?? HIGHLIGHT)[refused === 1 ? 0 : 1]} left out: ${(LEFT_OUT[req.kind] ?? HIGHLIGHT)[2]}.` } : {}) };
}

const both = (...xs: { about: Id[] }[]): Id[] => [...new Set(xs.flatMap((x) => x.about))];

const HIGHLIGHT = ['proposed highlight was', 'proposed highlights were', 'not a sentence that stands exactly once in the text that was sent, or of no known category'] as const;
const LEFT_OUT: Partial<Record<AiRequest['kind'], readonly [string, string, string]>> = {
  nuggets: ['proposed nugget was', 'proposed nuggets were', 'without a passage that stands exactly once in the text that was sent'],
  links: ['proposed link was', 'proposed links were', 'without a passage from the other side, or about something that was not in the request'],
  neighbour: ['comparison was', 'comparisons were', 'without a passage of each paper that stands exactly once in what was sent, or of no known relation'],
  'open-problems': ['proposed problem was', 'proposed problems were', 'without a reason, or without a nugget and a gap it comes from'],
  handout: ['proposal was', 'proposals were', 'about something that was not in the request, or a second one for the same point'],
};
