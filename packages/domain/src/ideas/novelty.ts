import { itemsOf } from '../ai/answer';
import type { Method } from '../ai/method';
import { QuoteFinder } from '../ai/quotes';
import type { Id, Idea, IdeaPoint } from '../types';
import { IDEA_FIELDS } from './idea';

/**
 * A model compares an idea with the papers linked to it (REQ-IDEA-04). It gets the idea and what the reader has of those
 * papers, never their whole text. Every point names one paper and quotes what was given about it; the application looks
 * the quotation up there. What comes back is an opinion on these papers alone: it is never the mark that an idea is new.
 */
export interface NoveltyPaper {
  workId: Id;
  title: string;
  year: number | null;
  /** The abstract, nuggets and notes, in this order: what does not fit is the end. */
  text: string;
  /** Other papers and projects whose rules hold for what stands in it. */
  about: Id[];
}

const RELATIONS: readonly IdeaPoint['relation'][] = ['same', 'close', 'differs'];
const MOST = 12;
/** With less room than this for each paper, the last ones stay out: a title alone says nothing. */
const LEAST = 100;
/** Who works on an idea, and where it may be published, says nothing about its novelty: that stays here. */
const KEPT_HERE: readonly string[] = ['people', 'venues'];
export const ideaText = (i: Pick<Idea, 'title' | 'fields'>): string =>
  [`Title: ${i.title.trim()}`, ...IDEA_FIELDS.flatMap(({ field, label }) => (!KEPT_HERE.includes(field) && i.fields[field]?.trim() ? [`${label}: ${i.fields[field].trim()}`] : []))].join('\n');

export interface BuiltNovelty {
  messages: { role: 'system' | 'user'; content: string }[];
  /** The papers as they are numbered in it, each with exactly the text that goes. */
  papers: NoveltyPaper[];
  cut: string[];
}

export function buildNovelty(idea: Pick<Idea, 'title' | 'fields'>, papers: readonly NoveltyPaper[], method: Method, o: { mark: string; room: number }): BuiltNovelty {
  const clean = (s: string) => s.split(o.mark).join('');
  const cut: string[] = [];
  const all = clean(ideaText(idea));
  const said = all.slice(0, Math.floor(o.room / 2));
  if (said.length < all.length) cut.push('your idea');
  const head = (p: NoveltyPaper, i: number) => `[Paper ${i + 1}: ${clean(p.title).slice(0, 300)}${p.year ? ` (${p.year})` : ''}]`;
  const left = (n: number) => o.room - said.length - papers.slice(0, n).reduce((sum, p, i) => sum + head(p, i).length + 3, 0);
  let fit = papers.length;
  while (fit > 1 && left(fit) / fit < LEAST) fit--;
  if (fit < papers.length) cut.push(`what you have of ${papers.length - fit === 1 ? 'one more paper' : `${papers.length - fit} more papers`}, for which there is no room`);
  let room = Math.max(0, left(fit));
  const sent = papers.slice(0, fit).map((p, i) => {
    // What a short one leaves is for those that follow.
    const whole = clean(p.text);
    const text = whole.slice(0, Math.floor(room / (fit - i)));
    room -= text.length;
    if (text.length < whole.length) cut.push(`what you have of “${p.title}”`);
    return { ...p, text };
  });
  return {
    messages: [
      { role: 'system', content: [...method.rules, `The marker line is: ${o.mark}`].join('\n') },
      { role: 'user', content: [o.mark, `[The idea]\n${said}`, ...sent.map((p, i) => `${head(p, i)}\n${p.text}`), o.mark, method.tasks.novelty].join('\n\n') },
    ],
    papers: sent, cut,
  };
}

/** The points that name a paper and quote what was given about it; the others are counted and left out. */
export function readNovelty(raw: string, papers: readonly NoveltyPaper[]): { ok: true; points: IdeaPoint[]; left: number } | { ok: false; reason: string } {
  const items = itemsOf(raw);
  if (!items) return { ok: false, reason: 'The model’s answer did not have the form ResearchBase asked for, so nothing was taken from it. Try again, or choose another model in Settings.' };
  const finder = new QuoteFinder({ pages: papers.map((p, i) => ({ page: i + 1, text: p.text })) } as ConstructorParameters<typeof QuoteFinder>[0], []);
  const points: IdeaPoint[] = [];
  let left = 0;
  for (const i of items) {
    const n = Number(i.paper);
    const p = papers[n - 1];
    const text = typeof i.text === 'string' ? i.text.trim().slice(0, 2_000) : '';
    const relation = RELATIONS.find((r) => r === i.relation);
    const at = p && typeof i.quote === 'string' ? finder.find(i.quote, [{ page: n, start: 0, end: p.text.length }]) : null;
    if (!p || !text || !relation || !at || points.length >= MOST) left++;
    else if (!points.some((x) => x.workId === p.workId && x.text === text)) points.push({ workId: p.workId, relation, text, quote: at.text, about: [...new Set([p.workId, ...p.about])] });
  }
  return { ok: true, points, left };
}
