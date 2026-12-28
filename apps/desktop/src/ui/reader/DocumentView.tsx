import { useState, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import type { Block, PaperDocument, Piece } from '@researchbase/domain/document';
import type { Id, PieceState, Work } from '@researchbase/domain/types';
import { authorsFull, yearLabel } from '../format';
import { PIECE_LABEL } from '../format';
import { Chart } from './charts';
import { MathEq } from './math';
import { blockOffsets, markableText, renderMarked, type MarkSpec } from './highlight';
import { pieceName } from './context';
import { regionAt, RegionMarks, RegionOverlay, type Rect, type RegionMark } from './RegionOverlay';

export interface RegionDraft {
  pieceId: Id;
  blockId: Id;
  page: number;
  rect: Rect;
  caption: string;
}

interface Props {
  doc: PaperDocument;
  work: Work;
  marksByBlock: Map<Id, MarkSpec[]>;
  regions: RegionMark[];
  currentPiece: Id | null;
  pieceStates?: Record<Id, PieceState> | null;
  /** Pieces whose AI content is withheld (Pass 2, not yet read). */
  lockedPieces?: Set<Id>;
  regionMode?: boolean;
  onRegion?: (d: RegionDraft) => void;
  onPieceClick?: (id: Id) => void;
  onMarkClick?: (id: Id) => void;
  idPrefix?: string;
  versionLabel?: string;
}

/** Renders a document version as pages. Text blocks carry offsets for anchoring. */
export function DocumentView(p: Props) {
  const pages = new Map<number, Piece[]>();
  for (const piece of p.doc.pieces) {
    const list = pages.get(piece.page) ?? [];
    list.push(piece);
    pages.set(piece.page, list);
  }
  const pageNos = [...pages.keys()].sort((a, b) => a - b);
  const total = Math.max(...pageNos);
  return (
    <div className="doc-pages">
      {pageNos.map((no, i) => (
        <section key={no} className="doc-page" aria-label={`Page ${no}`} data-page={no}>
          {i === 0 && (
            <header>
              <div className="doc-title">{p.work.title}</div>
              <div className="doc-authors">{authorsFull(p.work.authors)}</div>
              <div className="doc-venue">
                {[p.work.venue, yearLabel(p.work.year)].filter(Boolean).join(' · ')}
                {p.versionLabel ? ` · ${p.versionLabel}` : ''}
              </div>
            </header>
          )}
          {pages.get(no)!.map((piece) => (
            <PieceView key={piece.id} piece={piece} {...p} />
          ))}
          <div className="page-no">
            {no} / {total}
          </div>
        </section>
      ))}
    </div>
  );
}

function PieceView({ piece, ...p }: Props & { piece: Piece }) {
  const offsets = blockOffsets(piece);
  const state = p.pieceStates?.[piece.id];
  const current = p.currentPiece === piece.id;
  return (
    <div
      className={`doc-piece ${current ? 'is-current' : ''} ${piece.kind === 'figure' ? 'is-figure' : ''}`}
      id={`${p.idPrefix ?? ''}piece-${piece.id}`}
      data-piece={piece.id}
      onClick={() => p.onPieceClick?.(piece.id)}
    >
      {piece.kind === 'section' && <h2>{piece.number ? `${piece.number}  ${piece.title}` : piece.title}</h2>}
      {p.pieceStates && (
        <span className={`piece-badge piece-state st-${state ?? 'unread'}`} title={`${pieceName(piece)}: ${PIECE_LABEL[state ?? 'unread']}`}>
          {p.lockedPieces?.has(piece.id) && <Lock size={9} aria-hidden />}
          {PIECE_LABEL[state ?? 'unread']}
        </span>
      )}
      {piece.blocks.map((b, i) => (
        <BlockView key={b.id} block={b} piece={piece} offset={offsets[i]!} {...p} />
      ))}
    </div>
  );
}

function BlockView({ block, piece, offset, ...p }: Props & { block: Block; piece: Piece; offset: number }) {
  const marks = p.marksByBlock.get(block.id) ?? [];
  const text = markableText(block);
  const textAttrs = { 'data-block-text': block.id, 'data-piece': piece.id, 'data-offset': offset, 'data-page': piece.page };
  const marked = (t: string) => renderMarked(t, marks, p.onMarkClick);
  switch (block.kind) {
    case 'p':
      return <p {...textAttrs}>{marked(block.text)}</p>;
    case 'list':
      return (
        <ul {...textAttrs}>
          {block.items.map((it) => (
            <li key={it}>{it}</li>
          ))}
        </ul>
      );
    case 'eq':
      return (
        <RegionHost block={block} piece={piece} caption={`Equation ${block.label}: ${block.text}`} {...p}>
          <div className="doc-eq">
            <MathEq parts={block.parts} text={block.text} />
            <span className="eq-label">{block.label}</span>
          </div>
        </RegionHost>
      );
    case 'figure':
      return (
        <RegionHost block={block} piece={piece} caption={block.caption} {...p}>
          <figure className="doc-figure" style={{ margin: 0 }}>
            <Chart spec={block.chart} caption={block.caption} />
            <figcaption {...textAttrs}>{marked(text ?? '')}</figcaption>
          </figure>
        </RegionHost>
      );
    case 'table':
      return (
        <RegionHost block={block} piece={piece} caption={block.caption} {...p}>
          <div className="doc-table-wrap">
            <div className="doc-table-caption" {...textAttrs}>
              {marked(block.caption)}
            </div>
            <table className="doc-table">
              <thead>
                <tr>
                  {block.header.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((c, j) => (
                      <td key={j}>{c}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </RegionHost>
      );
  }
}

/** Wraps figures, tables and equations so a region can be drawn over them. */
function RegionHost({ block, piece, caption, children, ...p }: Props & { block: Block; piece: Piece; caption: string; children: ReactNode }) {
  const regions = p.regions.filter((r) => r.blockId === block.id);
  const [hover, setHover] = useState<string | undefined>();
  const open = (e: React.MouseEvent) => {
    const hit = p.regionMode ? undefined : regionAt(regions, e.currentTarget, e);
    if (hit) p.onMarkClick?.(hit.id);
  };
  return (
    <div className="region-host" data-region-block={block.id} title={hover} {...(regions.length ? { onClick: open, onMouseMove: (e: React.MouseEvent) => setHover(regionAt(regions, e.currentTarget, e)?.title) } : {})}>
      {children}
      <RegionMarks regions={regions} />
      {p.regionMode && <RegionOverlay caption={caption} onSelect={(rect) => p.onRegion?.({ pieceId: piece.id, blockId: block.id, page: piece.page, rect, caption })} />}
    </div>
  );
}
