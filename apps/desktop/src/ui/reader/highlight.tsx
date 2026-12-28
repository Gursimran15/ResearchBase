import type { CSSProperties, ReactNode } from 'react';
import type { Block, Piece } from '@researchbase/domain/document';
import type { HighlightCategory, Id } from '@researchbase/domain/types';

/** A highlight to draw over one block's text, in block-local offsets. */
export interface MarkSpec {
  id: Id;
  start: number;
  end: number;
  category: HighlightCategory;
  kind: 'human' | 'ai' | 'find';
  shared?: boolean;
  author?: string;
  title: string;
  findIndex?: number;
  current?: boolean;
  /** A note from another version (or changed text) found again by its quotation, not yet confirmed (review M7-04). */
  moved?: boolean;
  /** A colour of its own, and whether it is a line under the words. */
  colour?: string;
  underline?: true;
}

/** The colour a mark brought along, in place of that of its kind. */
export function ownColour(m: { colour?: string; underline?: true; category: HighlightCategory }): CSSProperties {
  const c = m.colour ?? `var(--c-${m.category})`;
  if (m.underline) return { background: 'none', boxShadow: `inset 0 -2px 0 ${c}` };
  return m.colour ? { background: `${c}55`, boxShadow: 'none' } : {};
}

/** The text of a block that carries marks (paragraph text, or a caption). */
export function markableText(b: Block): string | null {
  switch (b.kind) {
    case 'p':
      return b.text;
    case 'figure':
    case 'table':
      return b.caption;
    case 'list':
      return b.items.join('\n');
    default:
      return null;
  }
}

/** Offsets of each block inside pieceText(piece) (blocks joined with '\n'). */
export function blockOffsets(piece: Piece): number[] {
  const out: number[] = [];
  let off = 0;
  for (const b of piece.blocks) {
    out.push(off);
    off += blockFullText(b).length + 1;
  }
  return out;
}

function blockFullText(b: Block): string {
  switch (b.kind) {
    case 'p':
      return b.text;
    case 'eq':
      return b.text;
    case 'figure':
      return b.caption;
    case 'table':
      return [b.caption, b.header.join(' '), ...b.rows.map((r) => r.join(' '))].join(' ');
    case 'list':
      return b.items.join(' ');
  }
}

export interface Located {
  blockId: Id;
  start: number;
  end: number;
}

/**
 * Place a quotation in a piece. Stored offsets are used when they still match
 * the quoted text; otherwise the quote is searched for (relocation). Returns
 * null when it cannot be placed: it is then listed as unplaced, never moved
 * silently.
 */
export function locateInPiece(piece: Piece, quote: string, offsets?: { start: number; end: number }): Located | null {
  if (!quote) return null;
  const starts = blockOffsets(piece);
  if (offsets) {
    for (let i = 0; i < piece.blocks.length; i++) {
      const b = piece.blocks[i]!;
      const text = markableText(b);
      if (text === null) continue;
      const s = offsets.start - starts[i]!;
      if (s >= 0 && s + quote.length <= text.length && text.slice(s, s + quote.length) === quote) return { blockId: b.id, start: s, end: s + quote.length };
    }
  }
  for (const b of piece.blocks) {
    const text = markableText(b);
    if (text === null) continue;
    const i = text.indexOf(quote);
    if (i >= 0) return { blockId: b.id, start: i, end: i + quote.length };
  }
  // Whitespace-tolerant fallback.
  const norm = quote.replace(/\s+/g, ' ').trim();
  for (const b of piece.blocks) {
    const text = markableText(b);
    if (text === null) continue;
    const i = text.replace(/\s+/g, ' ').indexOf(norm);
    if (i >= 0 && text.replace(/\s+/g, ' ') === text) return { blockId: b.id, start: i, end: i + norm.length };
  }
  return null;
}

/** Render text split into marked segments. Overlaps produce adjacent segments. */
export function renderMarked(text: string, marks: MarkSpec[], onMarkClick?: (id: Id) => void): ReactNode {
  if (marks.length === 0) return text;
  const cuts = new Set<number>([0, text.length]);
  for (const m of marks) {
    cuts.add(Math.max(0, Math.min(text.length, m.start)));
    cuts.add(Math.max(0, Math.min(text.length, m.end)));
  }
  const points = [...cuts].sort((a, b) => a - b);
  const out: ReactNode[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (a === b) continue;
    const seg = text.slice(a, b);
    const covering = marks.filter((m) => m.start <= a && m.end >= b);
    const primary = covering.find((m) => m.kind === 'human') ?? covering.find((m) => m.kind === 'ai');
    const find = covering.find((m) => m.kind === 'find');
    if (!primary && !find) {
      out.push(seg);
      continue;
    }
    const cls = ['hl'];
    if (primary) {
      cls.push(`hl-${primary.category}`);
      if (primary.kind === 'ai') cls.push('is-ai');
      if (primary.shared) cls.push('is-shared');
    }
    if (find) cls.push(find.findIndex === -1 ? 'is-flash' : 'find-hit');
    if (find?.current) cls.push('is-current-hit');
    const title = covering
      .filter((m) => m.kind !== 'find')
      .map((m) => m.title)
      .join(' · ');
    out.push(
      <mark
        key={`${a}-${b}`}
        className={cls.join(' ')}
        data-mark-ids={covering.map((m) => m.id).join(' ')}
        data-author={primary?.author && primary.start === a ? primary.author : undefined}
        data-find-index={find?.findIndex}
        title={title || 'Search match'}
        style={primary?.kind === 'human' ? ownColour(primary) : undefined}
        onClick={primary && onMarkClick ? () => onMarkClick(primary.id) : undefined}
      >
        {seg}
      </mark>,
    );
  }
  return out;
}

/** Case-insensitive occurrences of a query in text. */
export function findAll(text: string, q: string): { start: number; end: number }[] {
  const query = q.trim().slice(0, 200);
  if (query.length < 2) return [];
  // Case-insensitive; a space in the query matches any run of white space, so a phrase broken across lines of a
  // PDF page (whose text holds line breaks) is found (review M7-03). A word hyphenated at a line end ("parti-" then
  // "tioning") or holding a soft hyphen is found too, as the text map's own rule joins it (review M8-05): between two
  // letters or digits of the query, a hyphen and line break or a soft hyphen may stand. A hyphen in the query may be
  // followed by a line break when the word goes on after it. Each optional piece sits between letters, which cannot match
  // it, so the pattern has no ambiguous repetition.
  const word = (w: string) => {
    const chars = Array.from(w);
    return chars
      .map((ch, i) => {
        const next = chars[i + 1];
        // A line break after a hyphen only inside a word: at a word's end the hyphen is followed by `\s+`, and `\n?`
        // there would match a line break in two ways (review M9-03).
        const esc = ch === '-' ? (next ? '-\\n?' : '-') : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return next && /[\p{L}\p{N}]/u.test(ch) && /[\p{L}\p{N}]/u.test(next) ? `${esc}(?:[-\u2010]\\n|\u00ad)?` : esc;
      })
      .join('');
  };
  const pattern = query.split(/\s+/).map(word).join('\\s+');
  const re = new RegExp(pattern, 'gi');
  const out: { start: number; end: number }[] = [];
  for (const m of text.matchAll(re)) if (m[0].length) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}
