import type { Work } from '../types';

/**
 * Where each bibliographic value of a paper came from (Run 4 W1, the goal's "clear bibliographic provenance"): Zotero, the
 * PDF, a file name, a bibliography file, a lookup, discovery, a group, or the person. Kept per field on the paper, set
 * wherever a value is put there, and shown beside the field. A paper of an earlier version has none; its record-level
 * origin (`importedFrom`, `metadataReview`) is shown instead.
 */
export const SOURCED_FIELDS = ['title', 'authors', 'year', 'venue', 'entryType', 'volume', 'number', 'pages', 'publisher', 'series', 'editors', 'doi', 'arxiv', 'url', 'abstract'] as const;
export type SourcedField = (typeof SOURCED_FIELDS)[number];
/** `person` also covers a value a person chose in the completion table or the details table: a person chose it there (review R4-1-15). */
export type FieldSource = 'zotero' | 'pdf' | 'file-name' | 'file' | 'crossref' | 'openalex' | 'arxiv' | 'discovery' | 'person' | 'group' | 'example';

export const SOURCE_LABEL: Record<FieldSource, string> = {
  zotero: 'from Zotero', pdf: 'read from the PDF', 'file-name': 'from the file name', file: 'from a bibliography file', crossref: 'from Crossref', openalex: 'from OpenAlex',
  arxiv: 'from arXiv', discovery: 'from a search outside', person: 'entered or confirmed by you', group: 'from the group', example: 'example data',
};

const SOURCES = new Set<string>(Object.keys(SOURCE_LABEL));
export const isFieldSource = (v: unknown): v is FieldSource => typeof v === 'string' && SOURCES.has(v);

/** The source of every field of a paper made from an import. */
export function importSource(importedFrom: Work['importedFrom']): FieldSource {
  switch (importedFrom) {
    case 'zotero': return 'zotero';
    case 'pdf': return 'pdf';
    case 'doi': return 'crossref';
    case 'arxiv': return 'arxiv';
    case 'discover': return 'discovery';
    case 'shared': return 'group';
    default: return 'file';
  }
}

const has = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Every field the paper has, marked with one source: for a paper just made. */
export function allFrom<W extends Pick<Work, SourcedField> & { fieldSources?: Work['fieldSources'] }>(w: W, source: FieldSource): W {
  const fieldSources: NonNullable<Work['fieldSources']> = {};
  for (const f of SOURCED_FIELDS) if (has(w[f]) && !(f === 'entryType' && w[f] === 'misc')) fieldSources[f] = source;
  return { ...w, fieldSources };
}

/** The fields whose value changed from `before` to `after` marked with `source`; a field that was emptied loses its mark. */
export function noteSources<W extends Pick<Work, SourcedField> & { fieldSources?: Work['fieldSources'] }>(before: W | null | undefined, after: W, source: FieldSource): W {
  if (!before) return allFrom(after, source);
  const fieldSources: NonNullable<Work['fieldSources']> = { ...(after.fieldSources ?? before.fieldSources ?? {}) };
  for (const f of SOURCED_FIELDS) {
    if (same(before[f], after[f])) continue;
    if (has(after[f])) fieldSources[f] = source; else delete fieldSources[f];
  }
  return { ...after, fieldSources };
}

/** Where a field's value came from, as far as is known: its own mark, otherwise the paper's origin. Null for an empty field. */
export function sourceOf(w: Pick<Work, SourcedField | 'importedFrom' | 'metadataReview'> & { fieldSources?: Work['fieldSources'] }, f: SourcedField): { source: FieldSource; known: boolean } | null {
  if (!has(w[f])) return null;
  const own = w.fieldSources?.[f];
  if (own) return { source: own, known: true };
  if (f === 'title' && w.metadataReview === 'file-name') return { source: 'file-name', known: false };
  return { source: w.metadataReview === 'pdf' ? 'pdf' : importSource(w.importedFrom), known: false };
}
