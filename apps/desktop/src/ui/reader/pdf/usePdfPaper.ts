import { useEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { WorkView } from '@researchbase/domain/client';
import type { PaperDocument } from '@researchbase/domain/document';
import { pdfPaperDocument } from '@researchbase/domain/pdfdocument';
import type { PageTextMap } from '@researchbase/domain/pdftext';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../../remote/remoteCore';

export interface PdfPaper {
  /** What the reader shows: the document, a reason it cannot be shown, or null while it opens. */
  opened: { doc: PaperDocument; versionId: Id } | { error: string } | null;
  /** `internalOnly`: a group's file shared only for internal reading; it is read here and not printed (R7-2-01). */
  pdf: { proxy: PDFDocumentProxy; map: PageTextMap; internalOnly: boolean } | null;
}

type Source = Pick<RemoteCore, 'readTextMap' | 'readVersion' | 'groupText' | 'groupOpenVersion'>;

/**
 * The version to open: the one asked for, else the most recent PDF of the paper. Its file must be here and its text
 * read: highlights are anchored in the text map, so a PDF is shown only with it (D-24).
 */
export function pickVersion(wv: WorkView | undefined, versionId: Id | null, canRead = true): { versionId: Id } | { error: string } | null {
  if (!wv) return null;
  // Without the extractor nothing is ever read, so "still reading" would never end (review M7-08).
  if (!canRead) return { error: 'This installation cannot read the text of PDFs, so it cannot show them with highlights. Restart ResearchBase; if this stays, report it.' };
  const pdfs = wv.versions.filter((v) => v.version.kind === 'pdf');
  const v = versionId ? wv.versions.find((x) => x.version.id === versionId) : [...pdfs].sort((a, b) => b.version.addedAt.localeCompare(a.version.addedAt))[0];
  if (wv.group && !v?.fileAvailable) return { error: `This file of “${wv.group.name}” cannot be opened now: it is no longer shared with you, or the group is locked or not on this computer. What you wrote is still in Notes.` };
  if (!v) return { error: 'This paper has no PDF in your library. Add it with “Add the PDF…”: it then belongs to this paper.' };
  if (!v.fileAvailable) return { error: 'The file of this version is not on this computer.' };
  const t = v.version.text;
  if (!t || t.state === 'pending') return { error: 'ResearchBase is still reading the text of this PDF. It opens here when that is done.' };
  if (t.state === 'failed') return { error: `The text of this PDF could not be read (${t.reason}), so it cannot be shown with highlights. Ask for another reading in Details.` };
  return { versionId: v.version.id };
}

/** Opens the chosen PDF version for the reader; the PDF.js document is destroyed when the version changes or the reader closes. */
export function usePdfPaper(source: Source | null, wv: WorkView | undefined, versionId: Id | null, canRead = true): PdfPaper {
  const picked = source ? pickVersion(wv, versionId, canRead) : null;
  const vid = picked && 'versionId' in picked ? picked.versionId : null;
  const workId = wv?.work.id ?? null;
  // A group's paper: the file and its text come from the group's copy, under the group's name for the paper.
  const groupId = wv?.group?.workspaceId ?? null;
  const there = wv?.group?.workId ?? null;
  const [state, setState] = useState<{ vid: Id; doc: PaperDocument; pdf: { proxy: PDFDocumentProxy; map: PageTextMap; internalOnly: boolean } } | { vid: Id; error: string } | null>(null);

  useEffect(() => {
    if (!source || !vid || !workId) return;
    let live = true;
    let destroy: (() => Promise<void>) | null = null;
    void (async () => {
      try {
        const [map, file] = await (groupId && there ? Promise.all([source.groupText(groupId, there, vid), source.groupOpenVersion(groupId, there, vid)]) : Promise.all([source.readTextMap(vid), source.readVersion(vid)]));
        if (!live) return;
        if (!map) throw new Error('Its text is not stored.');
        // PDF.js is loaded on first use, never in the demonstration (which shows authored documents).
        const { openPdf } = await import('./pdfjs');
        if (!live) return;
        const task = openPdf(file.bytes);
        destroy = task.destroy;
        const proxy = await task.promise;
        if (!live) return;
        setState({ vid, doc: pdfPaperDocument(workId, vid, map), pdf: { proxy, map, internalOnly: 'internalOnly' in file && file.internalOnly === true } });
      } catch (e) {
        if (live) setState({ vid, error: `The PDF could not be opened. ${e instanceof Error ? e.message : ''}`.trim() });
      }
    })();
    return () => {
      live = false;
      void destroy?.();
    };
  }, [source, vid, workId, groupId, there]);

  if (!source || !picked) return { opened: null, pdf: null };
  if ('error' in picked) return { opened: picked, pdf: null };
  if (!state || state.vid !== vid) return { opened: null, pdf: null };
  if ('error' in state) return { opened: { error: state.error }, pdf: null };
  return { opened: { doc: state.doc, versionId: vid }, pdf: state.pdf };
}
