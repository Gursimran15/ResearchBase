import { applyDetected } from './readDetails';
import { mergeWorks } from './mergeWorks';
import { allFrom, noteSources, sourceOf } from './provenance';
import { recordToWork } from '../biblio/fileImport';
import type { Work } from '../types';
import type { DetectedMetadata } from '../pdfmeta';

const work = (o: Partial<Work> = {}): Work => ({
  id: 'w', workspaceId: 's', entryType: 'misc', title: 'A paper', authors: [], year: null, venue: '', abstract: '', citationKey: '', keyAliases: [], keySource: 'researchbase',
  status: 'unknown', tags: [], addedAt: '2026-01-01T00:00:00Z', addedBy: 'me', importedFrom: 'pdf', hasBody: false, citationCount: null, topics: [], ...o,
});
const detected = (o: Partial<DetectedMetadata>): DetectedMetadata => ({ title: null, titleSource: null, authors: [], authorsSource: null, doi: null, arxivId: null, year: null, venue: null, volume: null, number: null, pages: null, entryType: null, status: null, unsure: {}, ...o });

describe('where each value came from (Run 4 W1, provenance)', () => {
  it('marks what an import brings with its source, and nothing that is empty', () => {
    const w = recordToWork({ entryType: 'article', title: 'T', authors: [{ given: 'A', family: 'B' }], year: 2024, venue: 'J', abstract: '', citationKey: 'k', status: 'published', tags: [] } as never, { id: 'w', workspaceId: 's', addedBy: 'me', addedAt: 'x', importedFrom: 'zotero', tagId: () => '' });
    expect(w.fieldSources).toEqual({ title: 'zotero', authors: 'zotero', year: 'zotero', venue: 'zotero', entryType: 'zotero' });
  });

  it('marks only what the PDF changed, and an edit by the person as theirs', () => {
    const before = allFrom(work({ title: 'From the file name', metadataReview: 'file-name' }), 'file-name');
    const read = applyDetected(before, detected({ title: 'The Real Title', year: 2024 }), '');
    expect(read.fieldSources).toMatchObject({ title: 'pdf', year: 'pdf' });
    const edited = noteSources(read, { ...read, year: 2023 }, 'person');
    expect(edited.fieldSources).toMatchObject({ title: 'pdf', year: 'person' });
    // A field that was emptied loses its mark.
    expect(noteSources(edited, { ...edited, year: null }, 'person').fieldSources?.year).toBeUndefined();
  });

  it('keeps, after a merge, the source of the side each value came from', () => {
    const a = allFrom(work({ id: 'a', title: 'Shared', venue: '' }), 'pdf');
    const b = allFrom(work({ id: 'b', title: 'Shared', venue: 'Workshop on Caches', importedFrom: 'zotero' }), 'zotero');
    expect(mergeWorks(a, b, {}, 'now').work.fieldSources).toMatchObject({ title: 'pdf', venue: 'zotero' });
  });

  it('falls back to the paper’s origin for papers of earlier versions, saying it is not known per field', () => {
    expect(sourceOf(work({ title: 'X', metadataReview: 'file-name' }), 'title')).toEqual({ source: 'file-name', known: false });
    expect(sourceOf(work({ venue: 'J', importedFrom: 'bibtex' }), 'venue')).toEqual({ source: 'file', known: false });
    expect(sourceOf(work(), 'venue')).toBeNull();
  });
});
