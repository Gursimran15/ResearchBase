// Importing bibliography files in the core (REQ-LIB-02, REQ-LIB-03, REQ-LIB-04): bytes from the interface are
// decoded, the format detected and the file parsed here; the plan is kept in the core, and the interface sees a
// view of it and sends back decisions by record index. Parsing and planning are the domain's (biblio/fileImport).
import { detectFormat, IMPORT_FORMAT_LABEL, parseBibliography, planFileImport, type FilePlan, type MatchableWork, type ParsedFile } from '@researchbase/domain/biblio/fileImport';
import type { ReferencePlanView } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';

/** The largest bibliography file read (the BibTeX parser's own limit). */
export const MAX_REFERENCE_FILE = 50 * 1024 * 1024;
/** At most this many errors and warnings are sent to the interface; the rest are counted. */
const MAX_MESSAGES = 500;

export interface StoredPlan {
  fileName: string;
  parsed: ParsedFile;
  plan: FilePlan;
  view: ReferencePlanView;
}

/**
 * Text of a bibliography file: UTF-8 (a byte order mark is dropped); a file that is not valid UTF-8 is read as
 * Windows-1252, which older exports use, with a warning.
 */
export function decodeBibliography(data: Uint8Array): { text: string; warning: string | null } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(data), warning: null };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(data), warning: 'The file is not UTF-8; it was read as Windows-1252. Check accented letters.' };
  }
}

const capped = <T>(xs: readonly T[], more: (n: number) => T): T[] => (xs.length > MAX_MESSAGES ? [...xs.slice(0, MAX_MESSAGES), more(xs.length - MAX_MESSAGES)] : [...xs]);

const authorLine = (as: readonly { family: string }[]) => (as.length > 3 ? `${as.slice(0, 3).map((a) => a.family).join(', ')} et al.` : as.map((a) => a.family).join(', '));

/** Reads, parses and plans a file; null when it is in no format ResearchBase imports. */
export function buildPlan(planId: Id, fileName: string, data: Uint8Array, works: readonly MatchableWork[], titleOf: (workId: Id) => string): StoredPlan | null {
  const { text, warning } = decodeBibliography(data);
  const format = detectFormat(text, fileName);
  if (!format) return null;
  const parsed = parseBibliography(text, format);
  if (warning) parsed.warnings.unshift(warning);
  return planRecords(planId, { fileName, format, formatLabel: IMPORT_FORMAT_LABEL[format] }, parsed, works, titleOf);
}

/** The same for records that came another way, as from a search. */
export function planRecords(planId: Id, of: Pick<ReferencePlanView, 'fileName' | 'format' | 'formatLabel'>, parsed: ParsedFile, works: readonly MatchableWork[], titleOf: (workId: Id) => string): StoredPlan {
  const plan = planFileImport(parsed.records, works);
  const view: ReferencePlanView = {
    planId, ...of, counts: plan.counts,
    errors: capped(parsed.errors, (n) => ({ entry: `${n} more`, message: 'not shown' })),
    errorCount: parsed.errors.length,
    warnings: capped(parsed.warnings, (n) => `And ${n} more warnings.`),
    items: plan.items.map((it) => ({
      index: it.index, kind: it.kind, title: it.record.title, authors: authorLine(it.record.authors), year: it.record.year, citationKey: it.record.citationKey,
      matches: it.kind === 'candidate' ? it.matches : [],
      keyCollision: it.kind === 'repeated' ? [] : it.keyCollision.map((c) => (c.startsWith('file:') ? { workId: null, title: `record ${Number(c.slice(5)) + 1} of this file` } : { workId: c, title: titleOf(c) })),
      ...(it.kind === 'repeated' ? { repeatedOf: it.of } : {}),
    })),
  };
  return { fileName: of.fileName, parsed, plan, view };
}
