import type { AiRequest } from '../client';
import type { PageTextMap } from '../pdftext';
import { isMarkedRead } from '../policy/aiVisibility';
import type { AiFragment, Id, ReaderState } from '../types';
import type { Method, TaskId } from './method';
import { material, takesMore, withoutPaper, type Given } from './pass3';
import { beginning, pieceName, textOfPiece, type ReadingPiece, type Span } from './pieces';

/** What of the paper goes with a request (REQ-AI-02). */
export type ScopeId = 'selection' | 'piece' | 'skim' | 'read' | 'paper';
export interface Scope {
  id: ScopeId;
  label: string;
  pieceIds: Id[];
}

export interface RequestContext {
  title: string;
  map: PageTextMap;
  pieces: readonly ReadingPiece[];
  reader: Pick<ReaderState, 'mode' | 'pieces' | 'pass1'>;
  /** What the reader has of earlier answers about this paper and may see now. */
  visible: readonly AiFragment[];
  method: Method;
  /** For Pass 3: what the reader rebuilt and kept. */
  given?: Given;
}

export interface BuiltRequest {
  messages: { role: 'system' | 'user'; content: string }[];
  /** The parts whose text is in the request: what comes back depends on all of them. */
  pieceIds: Id[];
  /** The very places of the text that are in it. */
  sent: Span[];
  /** Names of parts that did not fit; never left out without saying so. */
  left: string[];
  /** Names of parts sent only up to a point. */
  cut: string[];
  sentences?: string[];
  /** Earlier words of a model that are in it: what they rest on counts for this request too. */
  used: AiFragment[];
  /** For Pass 3: what is in it beside the paper, as it is numbered there, and what else that is about. */
  given?: Given;
  about: Id[];
}

const SKIM = /^(title and beginning|abstract|introduction|discussion|conclusions?.*)$/i;

const nameOf = (pieces: readonly ReadingPiece[], id: Id) => {
  const p = pieces.find((x) => x.id === id);
  return p ? pieceName(p) : 'This part';
};

/** The parts a request can be made with, the smallest that is enough first (it is the one chosen at the start). */
export function scopesFor(req: AiRequest, c: Pick<RequestContext, 'pieces' | 'reader'>): Scope[] {
  const second = c.reader.mode === 'pass2';
  const may = (ids: Id[]) => ids.length > 0 && (!second || ids.every((id) => isMarkedRead(c.reader.pieces[id])));
  const all = c.pieces.map((p) => p.id);
  const one = (...ids: Id[]): Scope => ({ id: 'piece', label: ids.map((id) => nameOf(c.pieces, id)).join(', '), pieceIds: ids });
  const read: Scope = { id: 'read', label: 'The parts you marked as read', pieceIds: all.filter((id) => isMarkedRead(c.reader.pieces[id])) };
  const paper: Scope = { id: 'paper', label: 'The whole paper', pieceIds: all };
  const inner = c.pieces.filter((p) => p.kind === 'section' && SKIM.test(p.title)).map((p) => p.id);
  const skim: Scope = inner.length >= 2
    ? { id: 'skim', label: `For skimming: ${inner.map((id) => nameOf(c.pieces, id)).join(', ')}`, pieceIds: inner }
    : { id: 'skim', label: 'For skimming: the first two pages and the last', pieceIds: [...new Set([...c.pieces.filter((p) => p.page <= 2), ...c.pieces.slice(-1)].map((p) => p.id))] };
  let out: Scope[];
  switch (req.kind) {
    case 'pass2-question':
    case 'pass2-feedback':
      out = [one(req.pieceId)];
      break;
    case 'contextual': {
      const touched = req.pieceIds ?? [req.pieceId];
      // What is asked about goes with every choice: while a part of it is unread, what else was read does not help.
      if (touched.length && !may(touched)) return [];
      if (req.region) {
        const alone: Scope = { id: 'selection', label: 'Only the picture', pieceIds: touched };
        const around = one(...touched);
        // A page without text, as in a scan, has only its picture; in Pass 2 nothing shows which part it belongs to.
        if (!touched.length) return second ? [] : [alone];
        out = [{ ...around, label: `The picture, with ${around.label}` }, alone, second ? { ...read, label: 'The picture, with the parts you marked as read' } : { ...paper, label: 'The picture, with the whole paper' }];
        break;
      }
      const selection: Scope = { id: 'selection', label: 'Only the selected passage', pieceIds: touched };
      const needsMore = ['assumption', 'evidence', 'limits'].includes(req.action);
      out = [...(needsMore ? [one(...touched), selection] : [selection, one(...touched)]), second ? read : paper];
      break;
    }
    case 'ask':
    case 'neighbour':
    case 'summary-check':
      out = second ? [read] : [paper, skim];
      break;
    case 'critical':
    case 'rebuild-compare':
      out = [paper];
      break;
    case 'rebuild-hint':
    case 'nuggets':
      out = [paper, skim];
      break;
    // No text of the paper is in it; what was kept of it says something about all of it.
    case 'links':
      out = [{ id: 'selection', label: 'Your nuggets and your projects, without the text of the paper', pieceIds: all }];
      break;
    case 'open-problems':
      out = [{ id: 'selection', label: 'Your nuggets and what your comparison found, without the text of the paper', pieceIds: all }];
      break;
    case 'handout':
      out = [{ id: 'selection', label: 'Your nuggets and open problems, without the text of the paper', pieceIds: all }];
      break;
    default:
      out = [skim, paper];
  }
  return out.filter((s) => may(s.pieceIds));
}

const TASK: Partial<Record<AiRequest['kind'], TaskId>> = {
  'pass1-highlights': 'highlights', 'standard-highlights': 'highlights', 'pass1-background': 'background', 'pass1-fivecs': 'fivecs', 'pass1-plan': 'plan',
  'pass2-question': 'question', 'pass2-feedback': 'feedback', neighbour: 'neighbour', ask: 'ask', 'summary-check': 'summary', critical: 'critical',
  'rebuild-hint': 'hint', 'rebuild-compare': 'rebuilt', nuggets: 'nuggets', links: 'links', 'open-problems': 'problems', handout: 'handout',
};

/** What can draw on what the reader wrote about other papers (READ-PRIN-02). */
export const usesContext = (req: AiRequest): boolean => ['pass1-background', 'pass1-fivecs', 'pass1-plan', 'ask'].includes(req.kind);

/** Whether this version can answer a request. */
export const answerable = (req: AiRequest): boolean => (req.kind === 'contextual' ? req.action !== 'compare' : TASK[req.kind] !== undefined);

/** The step of the ladder a part is at: each question takes the next, and then the open questions of the plan. */
export function rungFor(c: Pick<RequestContext, 'visible' | 'method' | 'reader'>, pieceId: Id): { id: string; ask: string; idx: number } {
  const idx = c.visible.filter((f) => f.kind === 'question' && f.pieceIds[0] === pieceId).length;
  const step = c.method.ladder[idx];
  if (step) return { ...step, idx };
  const plan = c.reader.pass1.plan;
  const open = plan.length ? plan[(idx - c.method.ladder.length) % plan.length] : undefined;
  return open ? { id: 'plan', ask: `this open question of the reader, as far as this part touches it: ${open}`, idx } : { id: 'generic', ask: 'something important that was not asked yet', idx };
}

/**
 * The exact messages of a request. All that is the paper's stands between two lines no paper can contain (`mark` is
 * random), its title and a selected passage too, apart from what is asked (REQ-AI-08, review M32-03). `room` is how many characters of the paper the model can take.
 */
export function buildRequest(req: AiRequest, scope: Scope, c: RequestContext, o: { mark: string; room: number; notes?: string; earlier?: { text: string; used: AiFragment[]; left: number } }): BuiltRequest {
  const task = req.kind === 'contextual' ? (req.action === 'question' ? 'question-me' : req.action) : TASK[req.kind]!;
  const fill: Record<string, string> = {
    categories: Object.entries(c.method.categories).map(([id, v]) => `"${id}" (${v.label}: ${v.meaning})`).join(', '),
  };
  const after: string[] = [];
  const cut: string[] = [];
  const used: AiFragment[] = [];
  let sentences: string[] | undefined;
  if (req.kind === 'pass2-question') {
    fill.rung = rungFor(c, req.pieceId).ask;
    const asked = c.visible.filter((f) => f.kind === 'question' && f.pieceIds[0] === req.pieceId);
    used.push(...asked);
    fill.asked = asked.map((f) => f.text).join(' / ') || 'nothing yet';
  } else if (req.kind === 'pass2-feedback') {
    const asked = c.visible.filter((f) => f.id === req.questionId);
    used.push(...asked);
    fill.question = asked[0]?.text ?? '';
    after.push(`The reader's answer:\n${req.answer.trim()}`);
  } else if (req.kind === 'ask') {
    after.push(`The reader's question:\n${req.question.trim()}`);
  } else if (req.kind === 'summary-check') {
    const all = splitSentences(req.summary);
    sentences = all.slice(0, SENTENCES);
    if (all.length > SENTENCES) cut.push(`your summary (${SENTENCES} of its ${all.length} sentences)`);
    after.push(`The reader's summary:\n${sentences.map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
  } else if (req.kind === 'pass1-fivecs' || req.kind === 'pass1-plan') {
    const background = c.visible.filter((f) => f.kind === 'background');
    used.push(...background);
    const terms = background.map((f) => `${String(f.meta?.term)} (${c.reader.pass1.background[String(f.meta?.bgId)] ?? 'undecided'})`);
    if (terms.length) after.push(`What the paper takes for granted, and what the reader said about each:\n${terms.join(', ')}`);
  }
  const region = req.kind === 'contextual' ? req.region : undefined;
  if (region) fill.page = String(region.page);
  const filled = (t: string) => t.replace(/\{(categories|rung|asked|question|page)\}/g, (all, k: string) => fill[k] ?? (k === 'page' ? all : ''));
  const earlier = req.kind === 'ask' && o.earlier?.text ? o.earlier : undefined;
  if (earlier) used.push(...earlier.used);
  const instruction = [task, ...(region ? ['picture' as const] : []), ...(earlier ? ['followup' as const] : [])].map((id) => filled(c.method.tasks[id])).join('\n\n');

  const pieceIds: Id[] = [];
  const left: string[] = [];
  const parts: string[] = [];
  const sent: Span[] = [];
  const own = takesMore(req.kind) && c.given ? material(req.kind, c.given, withoutPaper(req.kind) ? o.room : Math.floor(o.room / 2)) : undefined;
  if (own) {
    used.push(...own.used);
    left.push(...own.left);
    cut.push(...own.cut);
  }
  let room = o.room - (o.notes?.length ?? 0) - (earlier?.text.length ?? 0) - (own?.parts.reduce((n, s) => n + s.length, 0) ?? 0);
  for (const id of scope.pieceIds) {
    const p = c.pieces.find((x) => x.id === id);
    if (!p) continue;
    if (scope.id === 'selection') {
      pieceIds.push(id);
      continue;
    }
    // In reading order and without gaps: what does not fit is the end, and it is named.
    if (room <= 0) {
      left.push(pieceName(p));
      continue;
    }
    const spans = beginning(p.spans, room);
    const text = textOfPiece(c.map, { spans });
    if (spans.length < p.spans.length || spans.at(-1)!.end < p.spans.at(-1)!.end) cut.push(pieceName(p));
    room -= spans.reduce((n, s) => n + s.end - s.start, 0);
    pieceIds.push(id);
    sent.push(...spans);
    parts.push(`[${pieceName(p)}, page ${p.page}]\n${text}`);
  }
  if (req.kind === 'contextual' && !region) {
    parts.push(`[The selected passage]\n${req.selection.trim()}`);
    if (req.at) sent.push(req.at);
  }
  if (own) parts.push(...own.parts);
  // Inside the lines too: a note can hold a passage of another paper. Nothing of it is a place in this one.
  if (o.notes) parts.push(`[Notes of the reader]\n${o.notes}`);
  if (earlier) parts.push(`[Earlier in this conversation]\n${earlier.text}`);
  const clean = (s: string) => s.split(o.mark).join('');
  return {
    messages: [
      { role: 'system', content: [...c.method.rules, c.method.basis, `The marker line is: ${o.mark}`].join('\n') },
      { role: 'user', content: [o.mark, clean([`[Title]\n${c.title}`, ...parts].join('\n\n')), o.mark, instruction, ...(o.notes ? [c.method.tasks.context] : []), ...after.map(clean)].join('\n\n') },
    ],
    pieceIds: [...new Set([...pieceIds, ...used.flatMap((f) => f.pieceIds)])], sent, left, cut, used, about: own?.about ?? [], ...(sentences ? { sentences } : {}), ...(own ? { given: own.given } : {}),
  };
}

/** The sentences of a summary checked in one request. */
const SENTENCES = 60;

/** The sentences of a reader's summary, as they will be shown. */
export function splitSentences(text: string): string[] {
  return text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?]["'”’)]?)\s+(?=[\p{Lu}\d"'“(])/u).map((s) => s.trim()).filter(Boolean);
}
