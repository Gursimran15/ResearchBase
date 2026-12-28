import type { Work } from '../types';
import { escapeHtml, reportHtml } from './report';

const work = (o: Partial<Work>): Work => ({
  id: 'w', workspaceId: 'ws', entryType: 'article', title: 'Untitled', authors: [], year: null, venue: '', abstract: '', citationKey: '',
  keyAliases: [], keySource: 'researchbase', status: 'published', tags: [], addedAt: '2026-12-18T09:00:00Z', addedBy: 'me', importedFrom: 'pdf',
  hasBody: false, citationCount: null, topics: [], ...o,
});

describe('the printable report (REQ-EXP-05)', () => {
  const now = new Date('2026-12-18T10:00:00Z');

  it('lists each paper with its details, status, identifiers, tags and, when asked, its abstract', () => {
    const html = reportHtml({
      title: 'Replication study', now, includeAbstracts: true, tagName: (id) => (id === 't1' ? 'graphs' : undefined),
      works: [
        work({ title: 'Consensus under partition', authors: [{ given: 'Ana', family: 'Müller' }, { given: '', family: 'Synthetic Group', corporate: true }], year: 2024, venue: 'J. Synth.', volume: '3', pages: '1-9', doi: '10.1234/x', citationKey: 'muller2024', status: 'preprint', tags: ['t1', 'gone'], abstract: 'We show things.' }),
        work({ title: 'Unchecked', metadataReview: 'pdf' }),
      ],
    });
    expect(html).toContain('<h1>Replication study</h1>');
    expect(html).toContain('2 papers · 2026-12-18');
    expect(html).toContain('Ana Müller, Synthetic Group');
    expect(html).toContain('J. Synth., vol. 3, pp. 1-9, 2024 <span class="status">Preprint</span>');
    expect(html).toContain('DOI 10.1234/x · key muller2024');
    expect(html).toContain('Tags: graphs</p>');
    expect(html).toContain('We show things.');
    expect(html).toContain('year unknown');
    expect(html).toContain('Details not yet checked.');
    expect(reportHtml({ title: '', now, includeAbstracts: false, tagName: () => undefined, works: [work({ abstract: 'Hidden abstract' })] })).not.toContain('Hidden abstract');
  });

  it('escapes every text, and forbids scripts and loads by its own policy', () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>"\'&';
    const html = reportHtml({ title: evil, now, includeAbstracts: true, tagName: () => evil, works: [work({ title: evil, abstract: evil, venue: evil, authors: [{ given: evil, family: 'x' }], tags: ['t'] })] });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain(escapeHtml(evil));
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
