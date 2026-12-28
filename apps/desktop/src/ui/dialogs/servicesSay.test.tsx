import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { otherVersion, type CompletionAnswer, type CompletionFound } from '@researchbase/domain/library/complete';
import type { BibRecord } from '@researchbase/domain/biblio/interchange';
import type { Work } from '@researchbase/domain/types';
import { ServicesSay, sureOf } from './servicesSay';

// Another version found by title (D-112, review M53-A-10): the dialog says so, and what is taken at once leaves where
// it appeared, its identifier and its type alone.
const ada = { given: 'Ada', family: 'Example' };
const ben = { given: 'Ben', family: 'Sample' };
const rec = (o: Partial<BibRecord> = {}): BibRecord => ({ entryType: 'article', title: 'Sieves of Warm Sand', authors: [ada, ben], year: 2021, venue: 'Journal of Sieves', abstract: '', citationKey: '', status: 'published', tags: [], doi: '10.1234/sand', ...o });
const paper = { id: 'w1', title: 'Sieves of Warm Sand', authors: [ada, ben], year: null, venue: 'Proceedings of the Glass Conference', entryType: 'misc', abstract: '', metadataReview: { fields: ['title'] } } as unknown as Work;

describe('an answer that may be another version', () => {
  it('says so, and the sure values leave venue, identifier and type to be chosen one by one', () => {
    const record = rec();
    const version = otherVersion(paper, record);
    expect(version).not.toBeNull();
    const answer: CompletionAnswer = { source: 'Crossref', record, sure: true, doubts: [], retracted: false, version: version! };
    const found: CompletionFound = { workId: 'w1', how: 'title', state: 'found', message: '', answers: [answer] };
    const onUse = vi.fn();
    render(<ServicesSay w={paper} found={found} onUse={onUse} onForget={() => undefined} onByTitle={() => undefined} />);
    expect(screen.getByText(/It appeared in Journal of Sieves, and this paper names Proceedings of the Glass Conference\. It may be another version/)).toBeInTheDocument();
    const taken = sureOf(paper, found).map((p) => p.field);
    expect(taken).toContain('year');
    for (const field of ['venue', 'doi', 'entryType']) expect(taken).not.toContain(field);
    fireEvent.click(screen.getByRole('button', { name: /^Use the journal or conference from Crossref/i }));
    expect(onUse).toHaveBeenCalledWith([expect.objectContaining({ field: 'venue', value: 'Journal of Sieves', sure: false })]);
  });
});
