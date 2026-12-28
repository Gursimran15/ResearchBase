import type { Id } from './types';

/**
 * Structured text of one document version. In the desktop application this is
 * the versioned page text map produced by PDF.js (D-24, P1-6). In the prototype
 * synthetic papers are authored directly in this form and rendered as pages.
 */
export interface PaperDocument {
  workId: Id;
  versionId: Id;
  pieces: Piece[];
}

/** A piece is the Pass 2 unit: a section or a figure (READING_MODE.md). */
export interface Piece {
  id: Id;
  kind: 'section' | 'figure';
  number: string;
  title: string;
  page: number;
  blocks: Block[];
}

export type Block =
  | { kind: 'p'; id: Id; text: string }
  | { kind: 'eq'; id: Id; label: string; parts: EqPart[]; text: string }
  | { kind: 'figure'; id: Id; caption: string; chart: ChartSpec }
  | { kind: 'table'; id: Id; caption: string; header: string[]; rows: string[][] }
  | { kind: 'list'; id: Id; items: string[] };

/** A tiny equation description rendered as MathML (no TeX engine needed). */
export type EqPart =
  | { t: 'mi' | 'mn' | 'mo'; v: string }
  | { t: 'sub'; base: string; sub: string }
  | { t: 'sup'; base: string; sup: string }
  | { t: 'frac'; num: string; den: string }
  | { t: 'sum'; under: string; over: string };

export type ChartSpec =
  | {
      type: 'line';
      xLabel: string;
      yLabel: string;
      series: { name: string; points: [number, number][]; dashed?: boolean }[];
    }
  | { type: 'bar'; yLabel: string; groups: { label: string; values: { name: string; v: number }[] }[] }
  | { type: 'diagram'; nodes: { id: string; label: string; x: number; y: number }[]; edges: [string, string][] };

/** Plain text of a piece, used for search, quotation checks and anchoring. */
export function pieceText(piece: Piece): string {
  return piece.blocks
    .map((b) => {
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
    })
    .join('\n');
}

export interface QuoteMatch {
  pieceId: Id;
  start: number;
  end: number;
}

/**
 * Locate a quotation in the document. A quote counts as verified only when it
 * occurs exactly once in the given piece (or, without a piece, exactly once in
 * the whole document). Ambiguous and missing quotes are not verified (P1-6).
 */
export function locateQuote(doc: PaperDocument, quote: string, pieceId?: Id): QuoteMatch | null {
  const needle = normalizeForMatch(quote);
  if (needle.length < 8) return null;
  const matches: QuoteMatch[] = [];
  for (const piece of doc.pieces) {
    if (pieceId && piece.id !== pieceId) continue;
    const hay = normalizeForMatch(pieceText(piece));
    let from = 0;
    for (;;) {
      const i = hay.indexOf(needle, from);
      if (i < 0) break;
      matches.push({ pieceId: piece.id, start: i, end: i + needle.length });
      from = i + 1;
    }
  }
  return matches.length === 1 ? matches[0]! : null;
}

/** Whitespace folding only: signs, digits and negation are never altered. */
export function normalizeForMatch(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
