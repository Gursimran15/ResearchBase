import { linkableTitle } from '../wiki/links';
import type { AiFragment, Id, Nugget, NuggetLink, OpenProblem, Pass3Record } from '../types';
import { asWords } from './answer';

/**
 * Pass 3 (READ-PTHR-01 to 09, ADR 0029): what a model is given beside the paper, and the handout. What can be checked
 * here is checked: a number that was not given names nothing, and both sides of a link are quoted from what was given.
 */
interface Origin {
  /** The other papers and projects it is about or rests on: their rules hold wherever its words go (review M36-01). */
  about: Id[];
}
export interface GivenTarget extends Origin { kind: NuggetLink['target']['kind']; id: Id; name: string; text: string }
/** What an open problem can come from. */
export interface GivenGap extends Origin { from: 'left-out' | 'not-challenged' | 'contradicts'; text: string; of?: AiFragment }
export interface Given {
  rebuild: string;
  /** Tells the whole rebuild from a later one, also where only its beginning was sent (review M36-08). */
  rebuildOf: string;
  hints: AiFragment[];
  nuggets: (Pick<Nugget, 'id' | 'kind' | 'text' | 'quote'> & Origin)[];
  targets: GivenTarget[];
  problems: (Pick<OpenProblem, 'id' | 'title' | 'whyItMatters'> & Origin)[];
  gaps: GivenGap[];
}
export const NOTHING_GIVEN: Given = { rebuild: '', rebuildOf: '', hints: [], nuggets: [], targets: [], problems: [], gaps: [] };

/** The requests that something of the reader's, or another paper, goes with. */
export type GivenKind = 'neighbour' | 'rebuild-hint' | 'rebuild-compare' | 'nuggets' | 'links' | 'open-problems' | 'handout';
const KINDS: readonly string[] = ['neighbour', 'rebuild-hint', 'rebuild-compare', 'nuggets', 'links', 'open-problems', 'handout'];
export const takesMore = (kind: string): kind is GivenKind => KINDS.includes(kind);
/** These rest on what the reader kept, not on the text of the paper. */
export const withoutPaper = (kind: string): boolean => ['links', 'open-problems', 'handout'].includes(kind);

/** Relations to the reader's own work, and to what others wrote (READ-PTHR-06). */
export const RELATIONS = { project: ['fits', 'changes'], work: ['agrees', 'extends', 'contradicts'] } as const satisfies Record<NuggetLink['target']['kind'], readonly NuggetLink['relation'][]>;

const one = (s: string) => s.replace(/\s+/g, ' ').trim();
const FROM: Record<GivenGap['from'], string> = { 'left-out': 'left out of the rebuild', 'not-challenged': 'assumed and not challenged', contradicts: 'contradicts another work' };

/**
 * The points of one's own comparison and of the model's, and the contradictions among the links. `rests` names the other
 * papers a text of the reader rests on: they may have put an answer there (review M36-06).
 */
export function gapsOf(own: Pass3Record['own'], compare: readonly AiFragment[], links: readonly NuggetLink[], rests: (text: string) => Id[]): GivenGap[] {
  const lines = (s: string | undefined) => (s ?? '').split('\n').map((l) => one(l.replace(/^\s*[-*]\s+/, ''))).filter(Boolean);
  return [
    // The whole field is looked at: an answer of several lines is recognised only as a whole.
    ...([['left-out', own?.leftOut], ['not-challenged', own?.notChallenged]] as const).flatMap(([from, field]) => lines(field).map((text): GivenGap => ({ from, text, about: rests(field!) }))),
    ...compare.filter((f) => f.kind === 'rebuild-compare').flatMap((f): GivenGap[] => {
      const from = f.meta?.list;
      return from === 'left-out' || from === 'not-challenged' ? [{ from, text: one(f.text), about: f.about ?? [], of: f }] : [];
    }),
    ...links.filter((l) => l.relation === 'contradicts').map((l): GivenGap => ({ from: 'contradicts', text: one([l.text, l.remark, `“${l.there}”`].filter(Boolean).join(' ')), about: [...new Set([l.target.id, ...rests(l.remark), ...(l.about ?? [])])] })),
  ];
}

export interface Material {
  parts: string[];
  /** What is in it, in the order of its numbers. */
  given: Given;
  left: string[];
  cut: string[];
  about: Id[];
  used: AiFragment[];
}

/** What of this goes with a request, each thing whole or not at all, and numbered: an answer names it by its number. */
export function material(kind: GivenKind, all: Given, room: number): Material {
  const given: Given = { ...NOTHING_GIVEN };
  const out: Material = { parts: [], given, left: [], cut: [], about: [], used: [] };
  /** What goes brings its origin with it, whatever it is: no kind of request has to think of it. */
  const list = <T extends { about?: Id[] }>(heading: string, items: readonly T[], share: number, name: string, write: (x: T) => string): T[] => {
    let free = room * share;
    const taken: T[] = [];
    const lines: string[] = [];
    for (const x of items) {
      const t = `${taken.length + 1}. ${write(x)}`;
      if (t.length + 1 > free) continue;
      free -= t.length + 1;
      lines.push(t);
      taken.push(x);
      out.about.push(...(x.about ?? []));
    }
    if (lines.length) out.parts.push(`[${heading}]\n${lines.join('\n')}`);
    if (taken.length < items.length) out.left.push(`${items.length - taken.length} of ${name}`);
    return taken;
  };
  if (kind === 'neighbour') {
    // What was cut off is not given: a passage counts only from what was sent.
    given.targets = all.targets.slice(0, 1).map((t) => ({ ...t, text: t.text.slice(0, room) }));
    for (const t of given.targets) {
      if (t.text.length < all.targets[0]!.text.length) out.cut.push(`“${one(t.name)}”`);
      out.parts.push(`[The other paper: “${one(t.name)}”]\n${t.text}`);
      out.about.push(...t.about);
    }
    return out;
  }
  if (kind === 'rebuild-hint' || kind === 'rebuild-compare') {
    const whole = all.rebuild.trim();
    given.rebuild = whole.slice(0, Math.floor(room * 0.8));
    given.rebuildOf = digest(whole);
    if (given.rebuild.length < whole.length) out.cut.push('your rebuild');
    out.parts.push(`[The reader's rebuild${kind === 'rebuild-hint' ? ' so far' : ''}]\n${given.rebuild || '(nothing yet)'}`);
    if (kind === 'rebuild-hint') given.hints = list('Hints given before', all.hints, 0.2, 'the earlier hints', (h) => one(h.text));
    out.used.push(...given.hints);
    out.about = [...new Set(out.about)];
    return out;
  }
  given.nuggets = list('Nuggets the reader kept', all.nuggets, 0.4, 'your nuggets', (n) => `(${n.kind}) ${one(n.text)}${n.quote ? ` [in the paper: “${one(n.quote)}”]` : ''}`);
  if (kind === 'links') {
    given.targets = list('What they may be linked to', all.targets, 0.6, 'your projects and the papers you wrote about', (t) => `${t.kind === 'project' ? 'The reader’s own project' : 'Another work'} “${one(t.name)}”: ${one(t.text)}`);
  }
  if (kind === 'open-problems') {
    given.gaps = list('Gaps and contradictions', all.gaps, 0.4, 'the gaps', (g) => `(${FROM[g.from]}) ${g.text}`);
    out.used.push(...given.gaps.flatMap((g) => (g.of ? [g.of] : [])));
  }
  if (kind === 'open-problems' || kind === 'handout') {
    given.problems = list('Open problems the reader kept', all.problems, kind === 'handout' ? 0.5 : 0.2, 'your open problems', (p) => `${one(p.title)}${p.whyItMatters ? ` – ${one(p.whyItMatters)}` : ''}`);
  }
  out.about = [...new Set(out.about)];
  return out;
}

/** The longest hint, and how many words in a row it may share with the paper (READ-PTHR-02). */
export const HINT = { chars: 400, words: 8 } as const;
const words = (s: string): string[] => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
function runs(s: string, n: number): Set<string> {
  const w = words(s);
  return new Set(w.slice(0, Math.max(0, w.length - n + 1)).map((_, i) => w.slice(i, i + n).join(' ')));
}
/** Whether a hint says what the paper says, in its words. What the reader wrote already gives nothing away. */
export function givesAway(hint: string, paper: string, rebuild: string): boolean {
  const had = runs(rebuild, HINT.words);
  const said = [...runs(hint, HINT.words)].filter((r) => !had.has(r));
  if (!said.length) return false;
  // Letters alone: a word that a line of the page breaks is the same word (review M36-11).
  const there = words(paper).join('');
  return said.some((r) => there.includes(r.replaceAll(' ', '')));
}

/** Tells one text from another; a comparison keeps that of the rebuild it was made for. Not a protection. */
export function digest(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `${s.length}-${(h >>> 0).toString(36)}`;
}

const KIND: Record<Nugget['kind'], string> = { claim: 'Claim', method: 'Method', idea: 'Idea' };
/** As the text of a link or a heading, which end at these signs. */
const label = (s: string) => one(asWords(one(s)).replace(/[[\]|]/g, ' '));
/** Words of others in a page of one's own: no heading, list, tag or link of theirs (review M36-04). */
const safe = (s: string) => asWords(one(s)).replace(/\](?=\()/g, '] ').replace(/\[(?=\[)/g, '[ ').replace(/^([#>*+|-]|\d+[.)])/, '\\$1');

/** A proposed wording is for the words it was made for: after these were written anew it is not used (review M36-09). */
export const fitsWording = (f: Pick<AiFragment, 'meta'>, now: string): boolean => f.meta?.of === undefined || f.meta.of === digest(now.trim());

export interface HandoutOf {
  title: string;
  authors: string;
  year: number | null;
  doi?: string;
  /** Null for a page of a group: there the page belongs to the paper, and a link into one's own library leads nowhere. */
  workId: Id | null;
  nuggets: readonly Nugget[];
  problems: readonly OpenProblem[];
  /** Proposals of a model for single points and questions; only what the reader took is used. */
  wording: readonly AiFragment[];
}

/**
 * A handout (READ-PTHR-08): put together here and not by a model, so that no point loses its source and every open
 * problem has exactly one question (TC-RD-15).
 */
export function handoutOf(o: HandoutOf): { title: string; body: string } {
  const taken = new Map<string, AiFragment>();
  for (const f of o.wording) if (f.kind === 'handout' && (f.decision === 'accepted' || f.decision === 'edited')) taken.set(String(f.meta?.forId), f);
  const models = new Set<string>();
  const worded = (id: Id, text: string, model: string | undefined, of = text): string => {
    const t = taken.get(id);
    const f = t && fitsWording(t, of) ? t : undefined;
    const by = f ? (f.decision === 'accepted' ? f.model : undefined) : model;
    if (by) models.add(by);
    return safe(f?.text ?? text);
  };
  const source = (page: number | undefined) => {
    const at = page ? `p. ${page}` : 'the paper';
    return o.workId ? `[[paper:${o.workId}${page ? `#p${page}` : ''}|${at}]]` : at;
  };
  const points = o.nuggets.map((n) => [`**${KIND[n.kind]}.** ${worded(n.id, n.text, n.model)} (${source(n.at?.page)})`, ...(n.quote ? [`> ${safe(n.quote)}`] : [])].join('\n\n'));
  const problems = o.problems.filter((p) => p.status !== 'dropped').map((p) => {
    const from = o.nuggets.find((n) => n.id === p.nuggetId);
    const title = label(p.title);
    if (p.model) models.add(p.model);
    const question = worded(p.id, '', undefined, p.title) || (/[?？]$/.test(title) ? title : `What would settle this: ${title.replace(/[.。]$/, '')}?`);
    return [
      `### ${title}`, ...(p.whyItMatters.trim() ? [`Why it matters: ${safe(p.whyItMatters)}`] : []),
      ...(from ? [`It comes from: ${safe(from.text)} (${source(from.at?.page)})`] : []), `**Question to discuss:** ${question}`,
    ].join('\n\n');
  });
  const name = label(o.title) || 'Untitled paper';
  const cite = [safe(o.authors), o.year, o.doi && `https://doi.org/${o.doi}`].filter(Boolean).join(' · ');
  return {
    title: linkableTitle(`Handout: ${name}`).slice(0, 200),
    body: `${[
      `# ${name}`, ...(cite ? [cite] : []), ...(o.workId ? [`[[paper:${o.workId}|Open the paper]]`] : []),
      ...(points.length ? ['## What to take from it', ...points] : []),
      ...(problems.length ? ['## Open problems', ...problems] : []),
      ...(models.size ? [`*Some of the wording was proposed by a model (${[...models].map(label).join(', ')}) and chosen by the writer of this page.*`] : []),
    ].join('\n\n')}\n`,
  };
}
