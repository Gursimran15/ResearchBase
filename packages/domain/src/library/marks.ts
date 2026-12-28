import type { MarkPatch, NewMark } from '../client';
import type { AiFragment, Annotation, HighlightCategory, Id, MarkPart, OwnKind } from '../types';

// Marks in a paper: their kinds, colours and order (REQ-RDR-06, REQ-RDR-07, REQ-RDR-11, D-110, D-119; U-13, U-25).

export const KINDS: readonly HighlightCategory[] = ['highlight', 'question', 'claim', 'evidence', 'assumption', 'note'];
/** The kind of new marks until the reader chooses another: a plain highlight (Run 4 W6). */
export const FIRST_KIND: HighlightCategory = 'highlight';
export const KIND_NAME: Record<HighlightCategory, string> = { highlight: 'Highlight', question: 'Research question', claim: 'Claim', evidence: 'Evidence', assumption: 'Assumption', note: 'Note' };
// Each far from a selection's blue (W6): Claim was blue until Run 4 and looked selected.
export const KIND_COLOURS: Record<HighlightCategory, string> = { highlight: '#f5c400', question: '#d64545', claim: '#c2378a', evidence: '#2e9e5b', assumption: '#d9822b', note: '#8a8f98' };
/** The colours of the five kinds before Run 4: a colour that is still one of these was never chosen by the reader. */
export const OLD_KIND_COLOURS: Partial<Record<HighlightCategory, string>> = { claim: '#2f6fd6', assumption: '#d4a017' };
/** The colours of the kinds, with those that came with an older version brought up to date and a new kind filled in. */
export function kindColours(stored: Partial<Record<HighlightCategory, string>> | undefined): Record<HighlightCategory, string> {
  return Object.fromEntries(KINDS.map((k) => {
    const c = stored?.[k]?.toLowerCase();
    return [k, c && HEX_COLOUR.test(c) && c !== OLD_KIND_COLOURS[k] ? c : KIND_COLOURS[k]];
  })) as Record<HighlightCategory, string>;
}
const HEX_COLOUR = /^#[0-9a-f]{6}$/;

/** How a mark's fill, `alpha` of `colour` laid over `page`, stands out from the page: a contrast ratio of WCAG 2. */
export function fillContrast(colour: string, alpha: number, page = '#ffffff'): number {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [c, p] = [rgb(colour), rgb(page)];
  const lum = (v: number[]) => { const [r, g, b] = v.map((x) => { const s = x / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const a = lum(c.map((x, i) => alpha * x + (1 - alpha) * p[i]!));
  const b = lum(p);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
export const PARTS: readonly MarkPart[] = ['figure', 'table', 'equation', 'other'];
export const PART_NAME: Record<MarkPart, string> = { figure: 'Figure', table: 'Table', equation: 'Equation', other: 'Other part' };
export const MAX_OWN_KINDS = 20;

const HEX = /^#[0-9a-f]{6}$/i;

/** What is wrong with a list of one's own kinds, or null. Names are compared as a reader sees them, also with those of the five. */
export function ownKindsProblem(kinds: readonly OwnKind[]): string | null {
  if (kinds.length > MAX_OWN_KINDS) return `At most ${MAX_OWN_KINDS} kinds of your own. Remove one first.`;
  const names = new Set(KINDS.map((k) => KIND_NAME[k].toLowerCase()));
  const ids = new Set<Id>();
  for (const k of kinds) {
    const name = k.name.trim().replace(/\s+/g, ' ');
    if (!name || name.length > 40) return 'Give the kind a name of at most 40 characters.';
    if (names.has(name.toLowerCase())) return `There is a kind “${name}” already. Choose another name.`;
    if (!HEX.test(k.colour)) return 'Choose a colour for the kind.';
    if ([...k.sign.trim()].length > 2) return 'Give a sign of one or two characters.';
    if (!k.id || ids.has(k.id)) return 'Two kinds are the same: remove one.';
    names.add(name.toLowerCase());
    ids.add(k.id);
  }
  return null;
}
export const tidyKind = (k: OwnKind): OwnKind => ({ id: k.id, name: k.name.trim().replace(/\s+/g, ' '), colour: k.colour.toLowerCase(), sign: k.sign.trim() });

type Kinded = Pick<Annotation, 'category' | 'own' | 'colour'>;
/** One's own kind as it is called now; once it is gone from the list, as it was when the mark was made. */
export const ownKindOf = (a: Pick<Annotation, 'own'>, kinds: readonly OwnKind[]): OwnKind | null => (a.own ? (kinds.find((k) => k.id === a.own!.id) ?? a.own) : null);
export const kindNameOf = (a: Pick<Annotation, 'category' | 'own'>, kinds: readonly OwnKind[] = []): string => ownKindOf(a, kinds)?.name ?? KIND_NAME[a.category];
/** The colour a mark is drawn in where that is not the colour of one of the five kinds. */
export const colourOf = (a: Kinded, kinds: readonly OwnKind[]): string | undefined => a.colour ?? ownKindOf(a, kinds)?.colour;

export type KindFilter = 'all' | HighlightCategory | `own:${Id}`;
export const filterOf = (a: Pick<Annotation, 'category' | 'own'>): KindFilter => (a.own ? `own:${a.own.id}` : a.category);
export const isOfKind = (a: Pick<Annotation, 'category' | 'own'>, f: KindFilter): boolean => f === 'all' || filterOf(a) === f;

/** The mark after (or before) the one the reader is at, in the order given; from none, the first (or last). It goes round at the ends. */
export function stepMark(ids: readonly Id[], at: Id | null, dir: 1 | -1): Id | null {
  if (!ids.length) return null;
  const i = at === null ? -1 : ids.indexOf(at);
  if (i < 0) return dir === 1 ? ids[0]! : ids.at(-1)!;
  return ids[(i + dir + ids.length) % ids.length]!;
}

const MAX_BODY = 20_000;
/** A new mark as it is stored. `proposal` is the stored answer it names: the window only says which. */
export function newMark(input: NewMark, proposal: AiFragment | null, made: Pick<Annotation, 'id' | 'authorId' | 'createdAt' | 'audience'>): Annotation {
  return {
    ...made, workId: input.workId, anchor: input.anchor, category: input.own ? 'note' : input.category, ...(input.own ? { own: tidyKind(input.own) } : {}),
    ...(input.part && 'rect' in input.anchor ? { part: input.part } : {}), ...(proposal ? { fromAi: { id: proposal.id, model: proposal.model, at: proposal.createdAt } } : {}),
    body: input.body.slice(0, MAX_BODY), ...(input.colour ? { colour: input.colour } : {}), ...(input.underline && 'quote' in input.anchor ? { underline: true as const } : {}), replies: [],
  };
}

/**
 * What a person can change in a mark, as one string: the window's history sends the stamp it expects, and the core
 * compares it in the same transaction as the change (REQ-RDR-13, Run 5 M2). Where it stands, its replies and who made
 * it are not in it: they never change through these calls.
 */
export function markStamp(a: Pick<Annotation, 'body' | 'category' | 'own' | 'part' | 'colour' | 'underline' | 'audience'>): string {
  const own = a.own ? [a.own.id, a.own.name, a.own.colour, a.own.sign] : null;
  return JSON.stringify([a.body, a.category, own, a.part ?? null, a.colour ?? null, !!a.underline, a.audience.kind]);
}

/** The change that gives a mark back what it had: every field a patch can touch, as it was in `a`. */
export function restoringPatch(a: Annotation): MarkPatch {
  return {
    body: a.body,
    ...(a.own ? { own: a.own } : { category: a.category, own: null }),
    colour: a.colour ?? null,
    underline: !!a.underline,
    ...('rect' in a.anchor ? { part: a.part ?? null } : {}),
  };
}

/** A mark with a change. Where it stands, who made it, where it came from and its replies never change here. */
export function patchedMark(a: Annotation, p: MarkPatch): Annotation {
  const out: Annotation = { ...a };
  if (p.body !== undefined) out.body = p.body.slice(0, MAX_BODY);
  if (p.category) { out.category = p.category; delete out.own; }
  if (p.own) { out.category = 'note'; out.own = tidyKind(p.own); } else if (p.own === null) delete out.own;
  // A colour of its own belongs to the kind it was chosen with.
  if ((p.category || p.own) && p.colour === undefined && !a.from) delete out.colour;
  if (p.colour) out.colour = p.colour; else if (p.colour === null) delete out.colour;
  if (p.underline && 'quote' in a.anchor) out.underline = true; else if (p.underline === false) delete out.underline;
  if (p.part && 'rect' in a.anchor) out.part = p.part; else if (p.part === null) delete out.part;
  return out;
}
