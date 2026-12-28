import type { AiFragment, Id, PieceState, ReadingMode } from '../types';

/**
 * The single AI-visibility rule (READ-MODE-01..05, D-19, review P1-8).
 * Every view, search result, export and request path must call this; no view
 * re-implements it. The desktop core will own the authoritative copy (D-21);
 * this TypeScript version is the reference implementation and test oracle.
 */

export interface AiContext {
  /** AI switched on for this reader and allowed by the project's privacy policy. */
  aiEnabled: boolean;
  mode: ReadingMode;
  /** This reader's piece states for the document version being read. */
  pieces: Record<Id, PieceState>;
  /** Standard mode: the reader's show/hide setting for AI highlights. */
  showAiHighlights: boolean;
}

export type Verdict = { visible: true } | { visible: false; reason: string };

const READ_OR_LATER: ReadonlySet<PieceState> = new Set(['read', 'questioned', 'answered', 'checked', 'clear']);

export function isMarkedRead(state: PieceState | undefined): boolean {
  return state !== undefined && READ_OR_LATER.has(state);
}

/** Decide whether a stored or proposed AI fragment may be shown to this reader now. */
export function aiVisible(
  fragment: Pick<AiFragment, 'kind' | 'pieceIds' | 'readerId'>,
  ctx: AiContext,
  readerId: Id,
): Verdict {
  if (!ctx.aiEnabled) return { visible: false, reason: 'AI is turned off. Your own notes and highlights stay.' };
  // Per-reader provenance: one reader's generated content never reveals
  // material to another reader through their state (P1-8).
  if (fragment.readerId !== readerId) return { visible: false, reason: 'Generated for another reader.' };

  switch (ctx.mode) {
    case 'standard':
      if (fragment.kind === 'highlight' && !ctx.showAiHighlights) {
        return { visible: false, reason: 'AI highlights are hidden. They are kept and can be shown again.' };
      }
      return { visible: true };
    case 'pass1':
    case 'pass3':
    case 'critical':
      return { visible: true };
    case 'pass2': {
      // Unmapped content cannot be proven safe, so it is withheld.
      if (fragment.pieceIds.length === 0) {
        return { visible: false, reason: 'This content is not tied to a section, so it stays hidden in Pass 2.' };
      }
      const unread = fragment.pieceIds.filter((p) => !isMarkedRead(ctx.pieces[p]));
      if (unread.length > 0) {
        return {
          visible: false,
          reason:
            unread.length === fragment.pieceIds.length
              ? 'Mark this section as read first.'
              : 'This also draws on sections you have not marked as read.',
        };
      }
      return { visible: true };
    }
  }
}

/**
 * Whether an AI request about the given pieces may be sent at all. The rule is
 * the same as for display, applied before retrieval and sending, so a request
 * can never fetch content that would then be hidden.
 */
export function aiRequestAllowed(pieceIds: Id[], ctx: AiContext, readerId: Id): Verdict {
  return aiVisible({ kind: 'explanation', pieceIds, readerId }, { ...ctx, showAiHighlights: true }, readerId);
}

/** Order of Pass 2 states. The reader alone moves a piece to read and to clear. */
export const PIECE_ORDER: PieceState[] = ['unread', 'read', 'questioned', 'answered', 'checked', 'clear'];

export type PieceActor = 'reader' | 'ai';

/**
 * Validate a Pass 2 state change. Only the reader may set 'read' and 'clear',
 * and only the reader may move a piece back to 'unread' (READ-PTWO-05).
 */
export function canTransition(from: PieceState, to: PieceState, actor: PieceActor): boolean {
  if (to === 'unread') return actor === 'reader';
  if (to === 'read') return actor === 'reader' && from === 'unread';
  if (to === 'clear') return actor === 'reader' && from !== 'unread';
  const fi = PIECE_ORDER.indexOf(from);
  const ti = PIECE_ORDER.indexOf(to);
  return actor === 'ai' ? ti === fi + 1 && from !== 'unread' : ti > fi && from !== 'unread';
}
