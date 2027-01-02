import type { ContextualAction } from '@researchbase/domain/client';
import { createContext, useContext } from 'react';
import type { AiRequest, AiResult, CoreClient, CoreSnapshot, WorkView } from '@researchbase/domain/client';
import type { ReadingPiece } from '@researchbase/domain/ai/pieces';
import type { PaperDocument, Piece } from '@researchbase/domain/document';
import { aiVisible, type AiContext } from '@researchbase/domain/policy/aiVisibility';
import type { AiFragment, Id, OwnKind, Project, ReaderState, ReadingMode } from '@researchbase/domain/types';

export type RightTab = 'guide' | 'ask' | 'notes' | 'discussion' | 'sources';

/** A part of a paper one reads and marks: a section, a figure or a page. On a PDF `at` is where it begins. */
export interface Unit {
  id: Id;
  kind: string;
  number: string;
  title: string;
  page: number;
  at?: { page: number; start: number; end: number };
}
export const unitsOf = (pieces: readonly ReadingPiece[]): Unit[] =>
  pieces.map((p) => ({ id: p.id, kind: p.kind, number: p.number, title: p.title, page: p.page, ...(p.spans[0] ? { at: { ...p.spans[0], end: Math.min(p.spans[0].end, p.spans[0].start + 60) } } : {}) }));
/** The part being read on a page: the one chosen while it goes on there, else the first that begins there, else the one that goes on. */
export function unitOn(pieces: readonly ReadingPiece[], page: number, chosen: Id | null): Id | null {
  const here = pieces.filter((p) => p.spans.some((s) => s.page === page));
  return (here.find((p) => p.id === chosen) ?? here.find((p) => p.page === page) ?? here[0])?.id ?? null;
}

export interface ReaderCtxValue {
  core: CoreClient;
  snap: CoreSnapshot;
  wv: WorkView;
  doc: PaperDocument | null;
  versionId: Id | null;
  reader: ReaderState;
  aiCtx: AiContext;
  /** AI usable for this paper at all (setting, privacy mode and project policy). */
  aiOn: boolean;
  /** Whether this may be asked here: AI is on, and this version has an answer to it (Pass 3 follows in v0.4). */
  canAsk: (request: Pick<AiRequest, 'kind'> & { action?: ContextualAction }) => boolean;
  /** Why AI is off, when it is. */
  aiOffReason: string | null;
  groupProjects: Project[];
  /** What is read and marked one by one; on a PDF its sections, not the pages it is drawn in. */
  units: readonly Unit[];
  currentUnit: Id | null;
  goToUnit: (id: Id) => void;
  /** The parts of the paper a passage of the open document lies in. */
  unitsAt: (sel: { pieceId: Id; page?: number; start: number; end: number }) => Id[];
  /** Asks a model, after the reader saw what is sent where that applies. */
  send: (request: AiRequest) => Promise<AiResult>;
  currentPiece: Id | null;
  setCurrentPiece: (id: Id) => void;
  setRightTab: (t: RightTab) => void;
  /** Kinds of mark of the reader's own, beside the five. */
  kinds: readonly OwnKind[];
  /** Deletes a mark of one's own; Undo brings it back (REQ-RDR-13). */
  removeMark: (id: Id) => Promise<void>;
  /** Deletes several of one's own marks as one step, as the eraser does; says how many went. Others' are left. */
  removeMarks: (ids: readonly Id[], erased?: boolean, also?: string) => Promise<number>;
  /** Makes a mark; a private one enters the paper's undo history. */
  addMark: (input: import('@researchbase/domain/client').NewMark) => Promise<Id>;
  /** Several marks at once, one undo step (ADR 0060 §4). */
  addMarks: (inputs: readonly import('@researchbase/domain/client').NewMark[]) => Promise<Id[]>;
  /** Brings back one of one's deleted marks, as a step of the paper's history (review R5-2-05); says what happened. */
  bringBack: (a: import('@researchbase/domain/types').Annotation) => Promise<string>;
  /** Changes a mark; a change of one's own private mark enters the paper's undo history. */
  changeMark: (a: import('@researchbase/domain/types').Annotation, patch: import('@researchbase/domain/client').MarkPatch) => Promise<void>;
  /** Undoes (-1) or redoes (1) the last change of marks in this paper, and says what happened. */
  undoMark: (dir: -1 | 1) => Promise<void>;
  /** Opens the card of a mark, where it stands in the paper or beside a point. */
  openMark: (id: Id, at?: { left: number; right: number; top: number; bottom: number }) => void;
  hidePaper: boolean;
  setHidePaper: (v: boolean) => void;
  /** The PDF shown, in the application; null in the demonstration and while it opens. */
  pdf?: { proxy: import('pdfjs-dist').PDFDocumentProxy; map: import('@researchbase/domain/pdftext').PageTextMap; internalOnly: boolean } | null;
  /**
   * On a PDF: where each text note of this paper is in the open version, by the text map's rule (P1-6). Computed once
   * per change of the notes, the map or the version, not on every render (review M8-02). Empty elsewhere.
   */
  placements: ReadonlyMap<Id, import('@researchbase/domain/pdftext').Relocation>;
  /** Go to a note's passage: on a PDF where `placements` puts it, and nowhere, with a reason, if it has no place. */
  jumpTo: (pieceId: Id, quote?: string, annotationId?: Id) => void;
  /** On a PDF: show one place of the open version, as a choice among a note's possible places (B-43). */
  showPlace: (place: import('@researchbase/domain/pdftext').Place) => void;
  /** On a PDF: show a marked part of a page of the open version. */
  showPart: (part: { page: number; rect: { x: number; y: number; w: number; h: number } }) => void;
}

const Ctx = createContext<ReaderCtxValue | null>(null);
export const ReaderProvider = Ctx.Provider;

export function useReader(): ReaderCtxValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useReader outside ReaderProvider');
  return v;
}

/** The single visibility check, delegated to the core policy (never re-implemented here). */
export function isVisible(r: Pick<ReaderCtxValue, 'aiCtx' | 'snap'>, f: AiFragment): boolean {
  return aiVisible(f, r.aiCtx, r.snap.me.id).visible;
}

export function useVisibleFragments(filter: (f: AiFragment) => boolean): AiFragment[] {
  const r = useReader();
  return r.snap.aiFragments.filter((f) => f.workId === r.wv.work.id && filter(f) && isVisible(r, f));
}

export function defaultReader(readerId: Id, workId: Id): ReaderState {
  return {
    readerId,
    workId,
    status: 'unread',
    lastPiece: null,
    mode: 'standard',
    pieces: {},
    showAiHighlights: false,
    updatedAt: new Date(0).toISOString(),
    pass1: {
      background: {},
      fiveCs: {
        category: { text: '', checked: false },
        context: { text: '', checked: false },
        correctness: { text: '', checked: false },
        contributions: { text: '', checked: false },
        clarity: { text: '', checked: false },
      },
      considered: { credentials: '', audience: '', overt: '', covert: '' },
      decision: 'undecided',
      plan: [],
      neighbours: [],
    },
    pass3: { rebuild: '', rebuildFinished: false, hintsUsed: 0 },
  };
}

/**
 * The neighbours kept in Pass 1 by where they are now: one that was merged into another paper is that one, each once, and
 * the paper itself is none (review M42-01). What is stored stays as it is, so undoing the merge gives the first back.
 */
export function withNeighboursNow(r: ReaderState, merged: readonly { from: Id; to: Id }[]): ReaderState {
  const was = r.pass1.neighbours;
  const into = new Map(merged.map((m) => [m.from, m.to]));
  if (!was.some((id) => into.has(id))) return r;
  return { ...r, pass1: { ...r.pass1, neighbours: [...new Set(was.map((id) => into.get(id) ?? id))].filter((id) => id !== r.workId) } };
}

/** The stored neighbours with one more, or without some, each named as it is now; the others keep the identifier they were kept under (review M43-06). */
export function neighboursWith(stored: readonly Id[], merged: readonly { from: Id; to: Id }[], change: { add: Id } | { drop: readonly Id[] }): Id[] {
  if ('add' in change) return [...stored, change.add];
  const into = new Map(merged.map((m) => [m.from, m.to]));
  return stored.filter((id) => !change.drop.includes(into.get(id) ?? id));
}

export const MODE_LABEL: Record<ReadingMode, string> = {
  standard: 'Standard',
  pass1: 'Pass 1 · converge',
  pass2: 'Pass 2 · focus',
  pass3: 'Pass 3 · diverge',
  critical: 'Critical review',
};

export function pieceName(p: Pick<Piece, 'kind' | 'number' | 'title'> | Unit | undefined): string {
  if (!p) return 'Unknown location';
  if (p.kind === 'figure') return p.number;
  return p.number ? `§${p.number} ${p.title}` : p.title;
}

export function pieceLocation(doc: PaperDocument | null, pieceId: Id): string {
  const p = doc?.pieces.find((x) => x.id === pieceId);
  return p ? `${pieceName(p)}, p. ${p.page}` : 'unknown location';
}
