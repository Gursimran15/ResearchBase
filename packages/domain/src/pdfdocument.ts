import type { PaperDocument } from './document';
import { pagePieceId, type PageTextMap } from './pdftext';
import type { Id } from './types';

/**
 * The reader's document for a PDF (D-24, P1-6): one piece per page with text, its one block holding exactly the
 * page's text from the text map, so that page offsets are block offsets. Anchors made on it (`anchorFromRange`) and
 * the highlights drawn from them use the same offsets as the extractor's map, whatever the renderer draws.
 */
export function pdfPaperDocument(workId: Id, versionId: Id, map: PageTextMap): PaperDocument {
  return {
    workId,
    versionId,
    pieces: map.pages.map((p) => ({
      id: pagePieceId(p.page),
      kind: 'section' as const,
      // No section number: the outline and the footer read "Page 3", not "§3 Page 3" (review M7-08).
      number: '',
      title: `Page ${p.page}`,
      page: p.page,
      blocks: [{ kind: 'p' as const, id: pageBlockId(p.page), text: p.text }],
    })),
  };
}

/** The block of a PDF page in the reader's document. */
export const pageBlockId = (page: number): Id => `page-${page}-text`;
