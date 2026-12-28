import { mergeRecordInto } from '../biblio/fileImport';
import type { PublicationStatus, Work } from '../types';
import { isPublic, paperMode, statusFromSource } from './privacy';

const ALL: PublicationStatus[] = ['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'];
const AT = '2026-12-20T12:00:00.000Z';

describe('a status that a source gives (U-36)', () => {
  it('is confirmed only as the status the person meant, whichever computer either came from', () => {
    for (const status of ALL) for (const meant of ALL) {
      const open = isPublic({ status, statusConfirmed: { status: meant, at: AT } });
      expect([status, meant, open]).toEqual([status, meant, status === meant && ['published', 'accepted', 'preprint'].includes(status)]);
    }
    expect(ALL.some((status) => isPublic({ status }))).toBe(false);
  });

  it('never replaces what a person said, and never takes the mark of a paper that is not public', () => {
    for (const source of ALL) {
      for (const status of ALL.filter((s) => s !== 'unknown')) expect(statusFromSource({ status, statusConfirmed: { status, at: AT } }, source)).toBe(status);
      for (const status of ['unpublished', 'under-review'] as const) expect(['unpublished', 'under-review']).toContain(statusFromSource({ status }, source));
    }
    expect(statusFromSource({ status: 'unknown' }, 'published')).toBe('published');
    expect(statusFromSource({ status: 'published' }, 'unpublished')).toBe('unpublished');
    expect(statusFromSource({ status: 'published' }, 'unknown')).toBe('published');
  });

  it('opens nothing, also where a record is merged into a paper whose details are not checked', () => {
    for (const status of ALL) for (const source of ALL) for (const metadataReview of ['pdf', undefined] as const) {
      const w = { id: 'w', title: 'T', authors: [], year: null, venue: '', abstract: '', entryType: 'misc', citationKey: '', keyAliases: [], tags: [], status, ...(metadataReview ? { metadataReview } : {}) } as unknown as Work;
      const out = mergeRecordInto(w, { entryType: 'article', title: 'T', authors: [{ given: 'A', family: 'B' }], year: 2020, venue: 'J', abstract: '', citationKey: 'b2020', status: source, tags: [] }, []);
      expect([status, source, paperMode(out)]).toEqual([status, source, 'local-only']);
      if (status === 'unpublished' || status === 'under-review') expect(['unpublished', 'under-review']).toContain(out.status);
    }
  });
});
