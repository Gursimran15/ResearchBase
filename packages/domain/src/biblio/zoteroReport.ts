import type { Id, IsoDate } from '../types';

/** What became of every entry that Zotero gave (REQ-ZOT-09, ADR 0042): one line for each, kept after the import. */
export type ZoteroResult = 'new' | 'updated' | 'unchanged' | 'joined' | 'waiting' | 'left-out' | 'failed';
export type ZoteroLineKind = 'paper' | 'file' | 'note' | 'mark' | 'unreadable';
/** Where a file is, as far as ResearchBase could see. */
export type ZoteroFileState = 'here' | 'not-here' | 'moved' | 'link' | 'web-page' | 'refused' | 'not-asked' | 'unreadable';

export interface ZoteroLine {
  key: string;
  /** The line it is folded under: the paper of a file or note, the file of an annotation. */
  parent: string | null;
  kind: ZoteroLineKind;
  title: string;
  result: ZoteroResult;
  /** In plain words, for everything that is not here as it is in Zotero. */
  reason: string;
  file?: ZoteroFileState;
  /** Zotero's folders it lies in. */
  folders?: string[];
  workId?: Id;
}

export const RESULT_LABEL: Record<ZoteroResult, string> = {
  new: 'New', updated: 'Updated', unchanged: 'Unchanged', joined: 'Joined with a paper of yours', waiting: 'Waits for your decision', 'left-out': 'Left out', failed: 'Failed',
};
export const KIND_LABEL: Record<ZoteroLineKind, string> = { paper: 'Paper', file: 'File', note: 'Note', mark: 'Annotation', unreadable: 'Entry' };
export const FILE_LABEL: Record<ZoteroFileState, string> = {
  here: 'Here', 'not-here': 'Not on this computer', moved: 'Moved or deleted', link: 'Only a web address', 'web-page': 'A saved web page', refused: 'Not read', 'not-asked': 'Not asked for', unreadable: 'Could not be read',
};

export type ZoteroSums = Record<ZoteroLineKind, Partial<Record<ZoteroResult, number>>>;

export interface ZoteroReportHead {
  id: Id;
  library: { id: string; name: string };
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  /** `broken`: the program ended while it ran. */
  state: 'running' | 'done' | 'stopped' | 'broken';
  /** How many entries Zotero gave, and how many lines there are. They must agree. */
  entries: number;
  lines: number;
  sums: ZoteroSums;
  /** PDFs and other files that are missing here. */
  missing: number;
  /** What was asked for, to import the same again. */
  asked: { library: string; collectionKeys: string[] | null };
}
export interface ZoteroReport extends ZoteroReportHead { rows: ZoteroLine[]; notes: string[] }

export function sumsOf(lines: readonly ZoteroLine[]): ZoteroSums {
  const out: ZoteroSums = { paper: {}, file: {}, note: {}, mark: {}, unreadable: {} };
  for (const l of lines) out[l.kind][l.result] = (out[l.kind][l.result] ?? 0) + 1;
  return out;
}
const MISSING: ReadonlySet<ZoteroFileState> = new Set(['not-here', 'moved', 'refused', 'not-asked', 'unreadable']);
export const isMissing = (l: ZoteroLine): boolean => l.kind === 'file' && l.file !== undefined && MISSING.has(l.file);

/** A spreadsheet reads a text that begins with one of these as a formula. */
const guarded = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
const cell = (s: string) => { const g = guarded(s); return /[",;\r\n]/.test(g) ? `"${g.replace(/"/g, '""')}"` : g; };

export function reportCsv(lines: readonly ZoteroLine[]): string {
  const head = ['Zotero key', 'Belongs to', 'Kind', 'Title', 'Result', 'Reason', 'File', 'Folders'];
  const rows = lines.map((l) => [l.key, l.parent ?? '', KIND_LABEL[l.kind], l.title, RESULT_LABEL[l.result], l.reason, l.file ? FILE_LABEL[l.file] : '', (l.folders ?? []).join(' | ')]);
  return `\ufeff${[head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
