import { asWords } from '@researchbase/domain/ai/answer';
import { anchorFromRange } from '@researchbase/domain/pdftext';
import type { AiFragment, Id, TextAnchor } from '@researchbase/domain/types';
import { pieceName, type ReaderCtxValue } from './context';

type Reader = Pick<ReaderCtxValue, 'core' | 'addMarks' | 'wv' | 'doc' | 'pdf' | 'versionId' | 'units' | 'unitsAt'>;

/** Where a note about a part of the paper is tied: on a PDF to the words the part begins with. */
function anchorOf(r: Reader, pieceId: Id): TextAnchor {
  const at = r.units.find((u) => u.id === pieceId)?.at;
  if (at && r.pdf && r.versionId) return anchorFromRange(r.pdf.map, r.versionId, at.page, at.start, at.end);
  const piece = r.doc?.pieces.find((p) => p.id === pieceId);
  const first = piece?.blocks.find((b) => b.kind === 'p');
  const quote = first && first.kind === 'p' ? first.text.slice(0, 80) : '';
  return { versionId: r.versionId ?? '', pieceId, quote, prefix: '', suffix: '', start: 0, end: quote.length, page: piece?.page ?? 1 };
}

/** A quotation found in the open version, with its place in words. */
function passage(r: Reader, f: AiFragment): string | null {
  if (!f.quote?.verified) return null;
  const { at, pieceId, text } = f.quote;
  const unit = r.units.find((u) => u.id === (at && f.versionId === r.versionId ? r.unitsAt({ pieceId, ...at })[0] : pieceId));
  return `“${asWords(text)}”${unit ? ` (${pieceName(unit)}${unit.kind === 'page' ? '' : `, p. ${at?.page ?? unit.page}`})` : ''}`;
}

/** As many lines as a note takes, each whole: half of a model's line could not be told from the reader's words later. */
function fitting(lines: string[]): string {
  let room = 20_000;
  return lines.filter((l) => { const fits = l.length < room; if (fits) room -= l.length + 1; return fits; }).join('\n');
}

/**
 * Saves a question with its answer as the reader's own private note, tied to the passage it rests on (READ-PTWO-07).
 * `answers` are what a model said, each marked with the model and with whether the reader checked it.
 */
export async function saveQa(r: Reader, pieceId: Id, o: { question: string; askedByModel?: boolean; own?: string; answers?: readonly AiFragment[]; passages?: readonly AiFragment[]; remark?: string }): Promise<void> {
  const from = [...(o.answers ?? []), ...(o.passages ?? [])];
  const placed = from.find((f) => f.quote?.verified && f.quote.at && f.versionId === r.versionId);
  const at = placed?.quote?.at;
  const lines = [
    `Q: ${(o.askedByModel ? asWords(o.question) : o.question).trim()}`,
    ...(o.own !== undefined ? [`A: ${o.own.trim()}`] : []),
    ...(o.answers ?? []).map((f) => [`A (${f.model}, ${f.checked ? 'checked' : 'not checked'} by me): ${asWords(f.text)}`, passage(r, f)].filter(Boolean).join('\n   ')),
    ...(o.passages ?? []).map((f) => passage(r, f)).filter((p): p is string => p !== null).map((p) => `In the paper: ${p}`),
    ...(o.remark ? [o.remark] : []),
  ];
  // Through the paper's history, as every mark one makes: Undo takes it back (review R5-2-05).
  await r.addMarks([{
    workId: r.wv.work.id,
    anchor: at && r.pdf && r.versionId ? anchorFromRange(r.pdf.map, r.versionId, at.page, at.start, at.end) : anchorOf(r, pieceId),
    category: 'note', body: fitting([...new Set(lines)]), audience: { kind: 'private' },
  }]);
}
