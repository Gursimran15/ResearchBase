import type { SharedKind } from './policy/shared';
import { QUOTE_WITHOUT_FILE } from './policy/access';
import type { HighlightCategory, Id, IdeaField, IdeaStatus, IsoDate } from './types';
import { IDEA_FIELDS } from './ideas/idea';

/**
 * What the members of a project say to each other about its papers, as one member sees it (ADR 0021): annotations their
 * authors shared, discussions, pages, reading sessions, and the comments on them. It lives in the group's own copy,
 * apart from the notes of the personal library, which never leave it by themselves (REQ-SHR-06).
 */
interface Said {
  id: Id;
  projectId: Id;
  authorId: Id;
  createdAt: IsoDate;
  /** Changed here and not yet taken by the server. */
  unsent: boolean;
  /**
   * Written by someone else after the backup the group's server was restored from: the server does not have it, and only
   * its author can send it again. It can be read here, and let go.
   */
  lost?: true;
  /** Who removed it; absent while it is there. */
  removedBy?: Id;
  /** What this member may do with it now; the server decides again. */
  may: { edit: boolean; remove: boolean; restore: boolean; comment: boolean };
}
export interface SharedComment extends Said { text: string }
interface Discussed extends Said { comments: SharedComment[] }

export interface AnnotationDetails { category: HighlightCategory; text: string; quote: string; page: number | null }
export interface SessionDetails { date: string; presenterId: Id | null; handoutPageId: Id | null; archived: boolean; questions: string[] }
/**
 * A research idea shared in a project (D-148, ADR 0061): a page of the project that holds the idea's template instead of
 * free text. It is the project's, like a page: whoever may edit the project's papers writes, changes, removes and brings
 * it back; everyone who reads the project reads it and may comment. `workIds`: papers of the project it builds on.
 * A personal idea never goes to the group by itself; only what a member writes or copies into this form is sent.
 */
export interface SharedIdea { status: IdeaStatus; fields: Partial<Record<IdeaField, string>>; workIds: Id[] }

export type SharedItem =
  | (Discussed & { kind: 'shared-annotation'; workId: Id } & AnnotationDetails)
  | (Discussed & { kind: 'discussion'; workId: Id | null; title: string; settled: boolean })
  | (Discussed & { kind: 'page'; workId: Id | null; title: string; text: string; handout: boolean; idea?: SharedIdea })
  | (Discussed & { kind: 'session'; workId: Id } & SessionDetails);

/** About one paper, in every project this member reads it in; or in one project, without the notes on its papers. */
export type SharedScope = { workId: Id } | { projectId: Id };

/** What another member wrote, in a few words: enough to find it. `on`: what a comment belongs to. */
export interface SharedWord {
  id: Id;
  kind: Exclude<SharedKind, 'session'>;
  projectId: Id;
  workId: Id | null;
  authorId: Id;
  createdAt: IsoDate;
  words: string;
  on?: Id;
  lost?: true;
  /** A page that holds an idea. */
  idea?: true;
}
export type SharedSession = { id: Id; projectId: Id; workId: Id } & Omit<SessionDetails, 'handoutPageId'>;
/** Across the projects of one group this member reads: what the others wrote last, newest first, and the reading sessions by date. */
/** `partial`: some words are not kept on this computer, and so not listed (ADR 0024). */
export interface SharedOverview { words: SharedWord[]; sessions: SharedSession[]; partial?: true }
export const OVERVIEW_WORDS = 50;

/** A change by one person. `seen`: the same fields as they saw them; one that is different now is not written over. */
export type SharedChange =
  | ({ do: 'share-annotation'; projectId: Id; workId: Id } & AnnotationDetails)
  | { do: 'start-discussion'; projectId: Id; workId: Id | null; title: string; text: string }
  | { do: 'write-page'; projectId: Id; workId: Id | null; title: string; text: string; handout: boolean }
  | { do: 'write-idea'; projectId: Id; title: string; idea: SharedIdea }
  | ({ do: 'plan-session'; projectId: Id; workId: Id } & Omit<SessionDetails, 'archived'>)
  | { do: 'comment'; on: Id; text: string }
  | { do: 'edit'; id: Id; patch: SharedPatch; seen: SharedPatch }
  | { do: 'remove'; id: Id }
  | { do: 'restore'; id: Id }
  /** Takes what is `lost` off this computer, with the comments on it, also this member's: they belong to nothing else. */
  | { do: 'let-go'; id: Id };

export type SharedPatch = Partial<{ title: string; text: string; settled: boolean; category: HighlightCategory; idea: SharedIdea } & SessionDetails>;

/** What can be changed in each kind; what it is about stays (ADR 0021). */
export const CHANGEABLE: Record<SharedKind, readonly (keyof SharedPatch)[]> = {
  'shared-annotation': ['category', 'text'], discussion: ['title', 'settled'], page: ['title', 'text', 'idea'], comment: ['text'],
  session: ['date', 'presenterId', 'handoutPageId', 'archived', 'questions'],
};

/** Sizes the group server takes. */
export const SHARED_TITLE_MAX = 300;
export const SHARED_TEXT_MAX = 20_000;
export const SHARED_PAGE_MAX = 200_000;
/** An idea's statuses, as in the personal library (REQ-IDEA-02). */
export const SHARED_IDEA_STATUSES: readonly IdeaStatus[] = ['proposed', 'exploring', 'active', 'paused', 'done'];
/** At most this many papers an idea builds on, as for a personal idea (`IDEA_PAPERS`). */
export const SHARED_IDEA_PAPERS = 100;
const IDEA_KEYS: readonly string[] = IDEA_FIELDS.map((f) => f.field);
/**
 * At most this many characters an idea takes as JSON, so that a page holding one stays well under what the group's
 * server takes for one record (`BODY_MAX`, 262,144) with its title (review R5-6j-08).
 */
export const SHARED_IDEA_SIZE = 200_000;

/**
 * Whether a value is an idea as the group keeps it: a status, only the template's fields, each text of at most
 * SHARED_TEXT_MAX characters, distinct paper identifiers that `isId` accepts, and SHARED_IDEA_SIZE in all. The server
 * and every computer ask the same question when an idea is written; anything else is refused, never kept as sent.
 * `open`, for what a computer receives: parts a later version may add beside the three are ignored there, so that such
 * an idea does not stop the exchange (review R5-6j-08). The window writes an idea back through `sharedIdea`, which drops
 * them, and names what it saw in the open form (R5-6k-01).
 */
export function isSharedIdea(v: unknown, isId: (x: unknown) => boolean, open = false): v is SharedIdea {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if ((!open && Object.keys(o).length !== 3) || !SHARED_IDEA_STATUSES.includes(o.status as IdeaStatus)) return false;
  if (JSON.stringify(open ? { status: o.status, fields: o.fields, workIds: o.workIds } : o).length > SHARED_IDEA_SIZE) return false;
  const f = o.fields;
  if (typeof f !== 'object' || f === null || Array.isArray(f)) return false;
  if (!Object.entries(f).every(([k, x]) => IDEA_KEYS.includes(k) && typeof x === 'string' && x.length <= SHARED_TEXT_MAX)) return false;
  const w = o.workIds;
  return Array.isArray(w) && w.length <= SHARED_IDEA_PAPERS && w.every(isId) && new Set(w).size === w.length;
}

/** The idea as it is sent: fields without text left out, papers once each, in the order given. */
export function sharedIdea(i: SharedIdea): SharedIdea {
  const fields = Object.fromEntries(Object.entries(i.fields).filter(([k, x]) => IDEA_KEYS.includes(k) && typeof x === 'string' && x.trim() !== '')) as SharedIdea['fields'];
  return { status: i.status, fields, workIds: [...new Set(i.workIds)] };
}

/** Whether two ideas say the same once normalised: blank fields, a paper named twice and the papers' order do not count. */
export function sameIdea(a: SharedIdea, b: SharedIdea): boolean {
  const x = sharedIdea(a), y = sharedIdea(b);
  return x.status === y.status && IDEA_KEYS.every((k) => x.fields[k as keyof SharedIdea['fields']] === y.fields[k as keyof SharedIdea['fields']])
    && x.workIds.length === y.workIds.length && x.workIds.every((w) => y.workIds.includes(w));
}

/** The quotation as it may travel: whoever may not open the file sees no more of it (B-06), so nobody is sent more. */
export function sharedQuote(quote: string): string {
  const q = Array.from(quote.replace(/\s+/g, ' ').trim());
  return q.length > QUOTE_WITHOUT_FILE ? `${q.slice(0, QUOTE_WITHOUT_FILE).join('')}…` : q.join('');
}
